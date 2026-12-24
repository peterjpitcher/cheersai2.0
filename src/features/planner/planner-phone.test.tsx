// @vitest-environment jsdom
/* eslint-disable @next/next/no-img-element */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '@/components/providers/auth-provider';
import { PlannerCalendar } from '@/features/planner/planner-calendar-v2';
import { PlannerAgenda } from '@/features/planner/planner-agenda';
import type { AppUser } from '@/lib/auth/types';
import { detectConflicts } from '@/lib/scheduling/conflicts';
import type { ContentItem } from '@/types/content';

vi.mock('next/image', () => ({
  default: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} />,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/features/planner/post-drawer', () => ({
  PostDrawer: ({ contentId, open }: { contentId: string | null; open: boolean }) =>
    open ? <div data-testid="drawer">{contentId}</div> : null,
}));
vi.mock('@/features/planner/google-post-drawer', () => ({ GooglePostDrawer: () => null }));

/** A row shaped like the ones the wizard inserts: a platform column and no body_draft. */
function post(overrides: Partial<ContentItem> = {}): ContentItem {
  return {
    id: 'post-1',
    accountId: 'acc-1',
    contentType: 'event',
    status: 'scheduled',
    title: null,
    bodyDraft: null,
    campaignName: 'Quiz Night',
    preview: 'Bring your team on Wednesday',
    scheduledAt: new Date('2026-05-20T18:30:00.000Z'),
    eventDate: null,
    eventEndDate: null,
    couponCode: null,
    recurringDayOfWeek: null,
    autoConfirm: false,
    aiGenerationParams: null,
    thumbnailUrl: 'https://example.com/quiz.jpg',
    placement: 'feed',
    platform: 'facebook',
    createdAt: new Date('2026-05-01T12:00:00.000Z'),
    updatedAt: new Date('2026-05-01T12:00:00.000Z'),
    ...overrides,
  };
}

const POSTS = [
  post(),
  post({ id: 'post-2', platform: 'instagram', status: 'posted', campaignName: 'Live music', scheduledAt: new Date('2026-05-21T11:00:00.000Z') }),
  post({ id: 'post-3', status: 'failed', campaignName: null, preview: 'Sunday roast is back', scheduledAt: new Date('2026-05-22T09:00:00.000Z') }),
];

function renderCalendar(items: ContentItem[] = POSTS) {
  return render(
    <AuthProvider value={{ features: { linkedin: false, pinterest: false } } as unknown as AppUser}>
      <PlannerCalendar items={items} materialisedSlots={[]} month="2026-05" showImages />
    </AuthProvider>,
  );
}

const phone = () => within(screen.getByTestId('planner-phone-list'));
const phoneRows = () => phone().queryAllByTestId('post-row');
const chip = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-05-19T10:00:00.000Z'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('planner on a phone', () => {
  it('shows the picture, time, platform, status and a real title on every row', () => {
    renderCalendar();

    const [first] = phoneRows();
    expect(first?.querySelector('img')?.getAttribute('src')).toBe('https://example.com/quiz.jpg');
    expect(first).toHaveTextContent('19:30');
    expect(first).toHaveTextContent('Facebook');
    expect(first).toHaveTextContent('Scheduled');
    expect(first).toHaveTextContent('Quiz Night');
    expect(phone().queryByText('Untitled')).toBeNull();
    expect(first?.className).toContain('min-h-11');
    expect(first?.className).toContain('min-w-0');
  });

  it('marks a failed post', () => {
    renderCalendar();

    const failed = phoneRows()[2]!;
    expect(failed).toHaveTextContent('Sunday roast is back');
    expect(failed).toHaveTextContent('Failed');
    expect(within(failed).getByLabelText('Failed to send')).toBeInTheDocument();
    expect(within(phoneRows()[0]!).queryByLabelText('Failed to send')).toBeNull();
  });

  it('opens the post when a row is tapped', () => {
    renderCalendar();

    fireEvent.click(phoneRows()[0]!);

    expect(screen.getByTestId('drawer')).toHaveTextContent('post-1');
  });

  it('has a touch sized add button for each day, and one for an empty period', () => {
    renderCalendar();
    const add = phone().getByRole('link', { name: 'Create post for 20 May' });
    expect(add).toHaveAttribute('href', '/create');
    expect(add.className).toContain('size-11');
    cleanup();

    renderCalendar([]);
    expect(phone().getByRole('link', { name: 'Add a post' }).className).toContain('min-h-11');
  });
});

describe('planner filters', () => {
  it('shows posted posts when Posted is ticked', () => {
    renderCalendar();

    fireEvent.click(chip('Posted'));

    expect(phoneRows()).toHaveLength(1);
    expect(phoneRows()[0]).toHaveTextContent('Live music');
  });

  it('filters on the platform of the post', () => {
    renderCalendar();

    fireEvent.click(chip('Instagram'));

    expect(phoneRows()).toHaveLength(1);
    expect(phoneRows()[0]).toHaveTextContent('Live music');
  });

  it('counts queued and publishing posts as Scheduled', () => {
    renderCalendar([post({ id: 'q', status: 'queued' }), post({ id: 'p', status: 'publishing' })]);

    fireEvent.click(chip('Scheduled'));

    expect(phoneRows()).toHaveLength(2);
  });

  it('says so when nothing matches, and lets the chips wrap', () => {
    renderCalendar();

    fireEvent.click(chip('Draft'));

    expect(screen.getByText('Nothing matches these filters.')).toBeInTheDocument();
    expect(chip('Draft').parentElement?.className).toContain('flex-wrap');
    expect(chip('Instagram').parentElement?.className).toContain('flex-wrap');
    expect(chip('Draft').className).toContain('min-h-11');
  });

  it('applies the status from the address to the agenda', () => {
    render(<PlannerAgenda items={POSTS} materialisedSlots={[]} month="2026-05" statusFilter={['posted']} />);

    expect(screen.getAllByTestId('post-row')).toHaveLength(1);
    expect(screen.getByTestId('post-row')).toHaveTextContent('Live music');
  });
});

describe('clash warnings', () => {
  it('uses the platform column', () => {
    const clash = detectConflicts([post(), post({ id: 'other' })]);

    expect(clash).toHaveLength(1);
    expect(clash[0]?.suggestion).toContain('Quiz Night');
  });

  it('does not treat a feed post and its story as a clash', () => {
    expect(detectConflicts([post(), post({ id: 'story', placement: 'story' })])).toHaveLength(0);
  });

  it('ignores posts that have gone out or failed', () => {
    expect(detectConflicts([post({ status: 'posted' }), post({ id: 'b', status: 'failed' }), post({ id: 'c' })])).toHaveLength(0);
  });
});
