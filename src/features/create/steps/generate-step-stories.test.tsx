// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ToastProvider } from '@/components/providers/toast-provider';
import { generateContent } from '@/features/create/generate-client';
import type { ContentBrief } from '@/features/create/schemas/content-schemas';
import { GenerateStep } from '@/features/create/steps/generate-step';
import type { ScheduleSlot, SlotGeneratedCopy } from '@/types/content';

/** Ticking Stories only and back, blank captions, and openings in a campaign. */

vi.mock('@/features/create/generate-client', () => ({ generateContent: vi.fn(), regenerateWithModifier: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const slots = (count: number): ScheduleSlot[] =>
  Array.from({ length: count }, (_, i) => ({ key: `s${i}`, date: `2027-01-${String(i + 1).padStart(2, '0')}`, time: '09:00', source: 'manual' }));

const card = (key: string, body: string): SlotGeneratedCopy => ({
  slotKey: key,
  scheduledAt: '2027-01-01T09:00:00.000+00:00',
  status: 'ready',
  approved: true,
  copy: { facebook: { body }, instagram: { body } },
});

const EVENT = { contentType: 'event', title: 'Quiz', eventName: 'Quiz', eventDate: '2027-01-20', eventTime: '19:00', prompt: '', platforms: ['facebook'], placements: ['feed'] };
const seen: { latest: SlotGeneratedCopy[] } = { latest: [] };

function Harness({ brief, count = 1, initial = [] }: { brief: Record<string, unknown>; count?: number; initial?: SlotGeneratedCopy[] }) {
  const [copies, setCopies] = useState(initial);
  useEffect(() => {
    seen.latest = copies;
  }, [copies]);
  return (
    <ToastProvider>
      <GenerateStep
        contentId="draft-1"
        contentBrief={brief as unknown as ContentBrief}
        selectedSlots={slots(count)}
        generatedSlotCopies={copies}
        onSlotCopiesChange={setCopies}
        selectedMediaIds={[]}
        publishMode="schedule"
        isContextStale={false}
        onGeneratedWithContext={vi.fn()}
        onSaveDraft={vi.fn()}
        onScheduleAll={vi.fn()}
        onQueueAll={vi.fn()}
        isSubmitting={false}
        accountId="acc-1"
        libraryItems={[]}
        bannerDefaults={null}
      />
    </ToastProvider>
  );
}

describe('switching to stories only and back', () => {
  it('keeps the words and drops the automatic approval', async () => {
    const view = render(<Harness brief={EVENT} initial={[card('s0', 'My words.')]} />);

    view.rerender(<Harness brief={{ ...EVENT, placements: ['story'] }} />);
    await waitFor(() => expect(seen.latest[0]?.storyOnly).toBe(true));
    view.rerender(<Harness brief={EVENT} />);

    await waitFor(() => expect(seen.latest[0]?.storyOnly).toBeUndefined());
    expect(seen.latest[0]?.copy?.facebook.body).toBe('My words.');
    expect(seen.latest[0]?.approved).toBe(false);
  });
});

describe('a blank caption', () => {
  it('cannot be scheduled, even with a link that would be added', () => {
    render(<Harness brief={{ ...EVENT, ctaLinks: { facebook: 'https://pub.test/book' } }} initial={[card('s0', '')]} />);

    expect(screen.getByRole('button', { name: /^Schedule approved/ })).toBeDisabled();
  });
});

describe('a campaign written side by side', () => {
  const answer = (body: string) => ({ data: { copy: { facebook: { body }, instagram: { body } }, warnings: [] } }) as never;

  it('writes the first alone, then rewrites once a post that opens like another', async () => {
    let call = 0;
    let inFlight = 0;
    const together: number[] = [];
    vi.mocked(generateContent).mockImplementation(async () => {
      const n = ++call;
      inFlight += 1;
      together.push(inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      // The first three share their first three words; a rewrite does not.
      return answer(n <= 3 ? `Quiz night returns ${n}.` : `Something else entirely ${n}.`);
    });
    render(<Harness brief={EVENT} count={3} />);

    fireEvent.click(screen.getByRole('button', { name: /generate all \(3\)/i }));

    await waitFor(() => expect(seen.latest.map((c) => c.copy?.facebook.body)).toEqual([
      'Quiz night returns 1.',
      'Something else entirely 4.',
      'Something else entirely 5.',
    ]));
    expect(together.slice(0, 3)).toEqual([1, 1, 2]);
    expect(generateContent).toHaveBeenCalledTimes(5);
  });
});
