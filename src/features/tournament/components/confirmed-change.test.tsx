// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fixtureUpdateSchema } from '@/lib/tournament/validation';
import { FixtureRow } from './FixtureRow';

// A change that would remove posts is asked about first, and only a yes makes it.

const toggle = vi.fn(async (_t: string, _f: string, _showing: boolean, options: { confirmed?: boolean } = {}) =>
  options.confirmed
    ? { success: true, notice: '1 unsent post removed.' }
    : { success: false, needsConfirm: { title: 'Remove 1 unsent post?', description: 'Facebook post.', confirmLabel: 'Save changes', postIds: ['p-1'] } });
vi.mock('@/app/actions/tournament', () => ({
  toggleFixtureShowing: (...args: Parameters<typeof toggle>) => toggle(...args),
  ...actions, deleteFixture: vi.fn(),
  getFixturePreview: vi.fn(), getFixtureScreeningPreview: vi.fn(),
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh }), unstable_rethrow: () => {} }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
const actions = vi.hoisted(() => ({ updateFixture: vi.fn(), publishNowFixture: vi.fn(), saveAndGenerateFixture: vi.fn() }));
vi.mock('@/components/providers/toast-provider', () => ({ useToast: () => toast, appToast: toast }));
vi.mock('@/lib/sentry/browser', () => ({ reportBrowserError: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderRow(sport = 'football', over: Record<string, unknown> = {}, status = 'scheduled'): void {
  const fixture = {
    id: 'f-1', tournamentId: 't-1', matchNumber: 1, round: 'group_stage', groupName: null, teamA: 'England', teamB: 'Croatia',
    teamsConfirmed: true, showing: true, showingNote: null, bookingUrl: null, venueCity: null, kickOffAt: '2027-06-17T19:00:00Z', contentGenerated: true, ...over,
  };
  render(
    <table><tbody>
      <FixtureRow fixture={fixture as never} tournament={{ id: 't-1', sport, status: 'active' } as never} contentStatus={status as never} canGenerate />
    </tbody></table>,
  );
}

describe('a game on a phone', () => {
  it('is a stacked block with every part named, and a message across its full width', async () => {
    renderRow();
    const row = screen.getByRole('row');
    expect(row.className).toContain('max-md:grid');
    expect([...row.querySelectorAll(':scope > td[data-label]')].map((cell) => cell.getAttribute('data-label'))).toEqual(
      ['Game', 'Date and time', 'Team A', 'Team B', 'Round', 'Showing', 'Status'],
    );
    for (const name of ['Edit game', 'Delete game', 'Preview posts']) {
      expect(screen.getByRole('button', { name }).className).toContain('min-h-11');
    }
    expect(screen.getByRole('button', { name: 'Edit game' }).textContent).toBe('Edit');

    fireEvent.click(screen.getByRole('checkbox', { name: /showing england/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));
    expect((await screen.findByRole('status')).className).toContain('max-md:basis-full');
  });

  it('gives team names full-width labelled fields with 16 px text', () => {
    renderRow();
    fireEvent.click(screen.getByRole('button', { name: 'England' }));

    for (const [label, value] of [['Team A', 'England'], ['Team B', 'Croatia']] as const) {
      const input = screen.getByRole('textbox', { name: label }) as HTMLInputElement;
      expect(input.value).toBe(value);
      expect(input.className).toContain('w-full');
      expect(input.className).toContain('text-base');
      expect(input.closest('td')!.className).toContain('max-md:col-span-2');
    }
  });
});

describe('publishing now', () => {
  it('says when a post was given a later time', async () => {
    actions.publishNowFixture.mockResolvedValue({ success: true, notice: 'Facebook post will go at 14:30, the next free time.' });
    renderRow('football', {}, 'past_due');
    fireEvent.click(screen.getByRole('button', { name: 'Publish Now' }));

    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('14:30'));
    expect(toast.success).toHaveBeenCalledWith('Facebook post will go at 14:30, the next free time.');
  });
});

describe('a change that stops part of the way', () => {
  it.each([
    ['is refused', () => actions.publishNowFixture.mockResolvedValue({ success: false, error: '1 sent. Instagram post: no picture.' })],
    ['throws', () => actions.publishNowFixture.mockRejectedValue(new Error('network down'))],
  ])('redraws the list when it %s, so what was done shows', async (_name, arrange) => {
    arrange();
    renderRow('football', {}, 'past_due');
    fireEvent.click(screen.getByRole('button', { name: 'Publish Now' }));

    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('alert').textContent).toMatch(/1 sent|could not confirm/i);
  });
});

describe('editing a rugby game', () => {
  const screening = {
    screenLabel: 'Main', linearChannel: 'ITV1', screeningDecision: 'unconfirmed', broadcastDecision: 'confirmed',
    plannedEndAt: '2027-06-17T21:00:00.000Z', commentary: 'on', matchState: 'scheduled', contentRevision: 4,
  };

  it('sends the screening details and the revision the form was opened on', async () => {
    actions.updateFixture.mockResolvedValue({ success: true });
    renderRow('rugby_union', screening);
    fireEvent.click(screen.getByRole('button', { name: 'Edit game' }));
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(actions.updateFixture).toHaveBeenCalled());
    expect(actions.updateFixture.mock.calls[0]![2]).toMatchObject(screening);
  });

  it('sends the revision with a team name changed in the list', async () => {
    actions.updateFixture.mockResolvedValue({ success: true });
    renderRow('rugby_union', screening);
    fireEvent.click(screen.getByRole('button', { name: 'England' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Team A' }), { target: { value: 'France' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(actions.updateFixture).toHaveBeenCalled());
    expect(actions.updateFixture.mock.calls[0]![2]).toMatchObject({ teamA: 'France', contentRevision: 4 });
  });
});

describe('what the row sends', () => {
  // A game as the database read maps it, with its screening columns empty.
  const empty = {
    importKey: null, roundNumber: null, finalPosition: null, plannedEndAt: null, matchState: 'scheduled',
    screeningDecision: 'unconfirmed', broadcastDecision: 'unconfirmed', linearChannel: null, screenLabel: null,
    commentary: 'unconfirmed', sourceUrl: null, sourceCheckedAt: null, broadcastCheckedAt: null,
    screeningConfirmedAt: null, contentRevision: 1,
  };

  it('passes the server rules for a rugby game saved from the edit window', async () => {
    actions.updateFixture.mockResolvedValue({ success: true });
    renderRow('rugby_union', { ...empty, screenLabel: 'Main' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit game' }));
    fireEvent.change(screen.getByRole('textbox', { name: /screen allocation/i }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(actions.updateFixture).toHaveBeenCalled());
    const parsed = fixtureUpdateSchema.safeParse(actions.updateFixture.mock.calls[0]![2]);
    expect(parsed.error?.issues).toBeUndefined();
  });

  it('passes the server rules for a football team name saved in the list', async () => {
    actions.updateFixture.mockResolvedValue({ success: true });
    renderRow('football', empty);
    fireEvent.click(screen.getByRole('button', { name: 'England' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Team A' }), { target: { value: 'France' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(actions.updateFixture).toHaveBeenCalled());
    expect(fixtureUpdateSchema.safeParse(actions.updateFixture.mock.calls[0]![2]).error?.issues).toBeUndefined();
  });

  it('closes the edit window when the game saved but its posts failed, so the next save is not refused', async () => {
    actions.saveAndGenerateFixture.mockResolvedValue({ success: false, saved: true, error: 'This post could not be created.' });
    renderRow('football', { ...empty, teamsConfirmed: true });
    fireEvent.click(screen.getByRole('button', { name: 'Edit game' }));
    fireEvent.click(screen.getByRole('button', { name: /generate/i }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('alert').textContent).toContain('The game was saved. This post could not be created.');
  });
});

describe('turning showing off for a game with posts', () => {
  it('changes it only after a yes', async () => {
    renderRow();
    fireEvent.click(screen.getByRole('checkbox', { name: /showing england vs croatia/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.getByText('1 unsent post removed.')).toBeTruthy());
    expect(toggle).toHaveBeenLastCalledWith('t-1', 'f-1', false, { confirmed: true, postIds: ['p-1'] });
    // Said aloud too, not only written in the row.
    expect(toast.success).toHaveBeenCalledWith('1 unsent post removed.');
  });

  it('changes nothing after a no', async () => {
    renderRow();
    fireEvent.click(screen.getByRole('checkbox', { name: /showing england vs croatia/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull());
    expect(toggle).toHaveBeenCalledTimes(1);
  });
});
