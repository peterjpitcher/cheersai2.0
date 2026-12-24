// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FixtureRow } from './FixtureRow';

// A change that would remove posts is asked about first, and only a yes makes it.

const toggle = vi.fn(async (_t: string, _f: string, _showing: boolean, options: { confirmed?: boolean } = {}) =>
  options.confirmed
    ? { success: true, notice: '1 unsent post removed.' }
    : { success: false, needsConfirm: { title: 'Remove 1 unsent post?', description: 'Facebook post.', confirmLabel: 'Save changes' } });
vi.mock('@/app/actions/tournament', () => ({
  toggleFixtureShowing: (...args: Parameters<typeof toggle>) => toggle(...args),
  updateFixture: vi.fn(), deleteFixture: vi.fn(), saveAndGenerateFixture: vi.fn(), publishNowFixture: vi.fn(),
  getFixturePreview: vi.fn(), getFixtureScreeningPreview: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), unstable_rethrow: () => {} }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/sentry/browser', () => ({ reportBrowserError: vi.fn() }));

afterEach(() => {
  cleanup();
  toggle.mockClear();
});

function renderRow(): void {
  const fixture = {
    id: 'f-1', tournamentId: 't-1', matchNumber: 1, round: 'group_stage', groupName: null, teamA: 'England', teamB: 'Croatia',
    teamsConfirmed: true, showing: true, showingNote: null, bookingUrl: null, venueCity: null, kickOffAt: '2027-06-17T19:00:00Z', contentGenerated: true,
  };
  render(
    <table><tbody>
      <FixtureRow fixture={fixture as never} tournament={{ id: 't-1', sport: 'football', status: 'active' } as never} contentStatus={'scheduled' as never} canGenerate />
    </tbody></table>,
  );
}

describe('turning showing off for a game with posts', () => {
  it('changes it only after a yes', async () => {
    renderRow();
    fireEvent.click(screen.getByRole('checkbox', { name: /showing england vs croatia/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.getByText('1 unsent post removed.')).toBeTruthy());
    expect(toggle).toHaveBeenLastCalledWith('t-1', 'f-1', false, { confirmed: true });
  });

  it('changes nothing after a no', async () => {
    renderRow();
    fireEvent.click(screen.getByRole('checkbox', { name: /showing england vs croatia/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull());
    expect(toggle).toHaveBeenCalledTimes(1);
  });
});
