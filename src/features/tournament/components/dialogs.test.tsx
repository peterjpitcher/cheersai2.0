// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Tournament, TournamentFixture } from '@/types/tournament';

import { CreateTournamentButton } from './CreateTournamentButton';
import { FixtureRow } from './FixtureRow';
import { FixtureTable } from './FixtureTable';
import { TournamentHeader } from './TournamentHeader';

const actions = vi.hoisted(() => ({
  createTournament: vi.fn(),
  createFixture: vi.fn(),
  updateTournament: vi.fn(),
  updateTournamentStatus: vi.fn(),
  deleteTournament: vi.fn(),
  regenerateFeedApiKey: vi.fn(),
  disableFeedApiKey: vi.fn(),
  bulkGenerateAction: vi.fn(),
  saveAndGenerateFixture: vi.fn(),
  updateFixture: vi.fn(),
  toggleFixtureShowing: vi.fn(),
  publishNowFixture: vi.fn(),
  deleteFixture: vi.fn(),
  importFixtures: vi.fn(),
  getFixturePreview: vi.fn(),
  getFixtureScreeningPreview: vi.fn(),
}));
vi.mock('@/app/actions/tournament', () => actions);
vi.mock('@/app/actions/tournament-images', () => ({ getTournamentBaseImageUploads: vi.fn(async () => []) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), unstable_rethrow: () => {} }));
vi.mock('@/components/providers/toast-provider', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/lib/sentry/browser', () => ({ reportBrowserError: vi.fn() }));

const tournament: Tournament = {
  id: 't-1', accountId: 'a-1', name: 'Test cup', slug: 'test-cup', status: 'draft', sport: 'football',
  baseImageSquareId: null, baseImageStoryId: null, houseRulesText: null, postTemplate: 'Template',
  platforms: ['facebook'], postLeadHours: 24, feedApiKey: 'old-key', createdAt: '', updatedAt: '',
} as Tournament;

// 18:00 UTC in June is 19:00 in London.
const fixture = {
  id: 'f-1', tournamentId: 't-1', matchNumber: 1, round: 'group_stage', groupName: null, teamA: 'England', teamB: 'Croatia',
  teamsConfirmed: true, showing: true, showingNote: null, bookingUrl: null, venueCity: null,
  kickOffAt: '2027-06-17T18:00:00Z', contentGenerated: true, contentRevision: 1,
} as unknown as TournamentFixture;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-10T12:00:00Z'));
  vi.clearAllMocks();
  actions.getFixturePreview.mockResolvedValue({
    success: true,
    items: [{ placement: 'feed', platform: 'facebook', status: 'scheduled', scheduledFor: '2027-06-16T18:00:00Z', imageUrl: null, captionText: null }],
  });
  actions.regenerateFeedApiKey.mockResolvedValue({ success: true, apiKey: 'new-key' });
  actions.disableFeedApiKey.mockResolvedValue({ success: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function row() {
  return (
    <table><tbody>
      <FixtureRow fixture={fixture} tournament={tournament} contentStatus="scheduled" canGenerate />
    </tbody></table>
  );
}

function openFrom(name: string): HTMLElement {
  const opener = screen.getByRole('button', { name });
  opener.focus();
  fireEvent.click(opener);
  return opener;
}

const header = () => <TournamentHeader tournament={tournament} fixtures={[fixture]} preconditionsMissing={[]} />;
const table = () => <FixtureTable tournament={tournament} fixtures={[]} canGenerate />;

/** Fields a screen reader would read with no name. */
function unnamed(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll<HTMLInputElement>('input:not([type="hidden"]), select, textarea'))
    .filter((field) => !field.labels?.length && !field.getAttribute('aria-label'))
    .map((field) => field.outerHTML);
}

const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

describe('tournament dialogs', () => {
  it.each([
    ['create', () => <CreateTournamentButton />, 'New Tournament', 'New Tournament'],
    ['settings', header, 'Settings', 'Tournament Settings'],
    ['add game', table, 'Add game', 'Add game'],
    ['import', table, 'Import CSV', 'Import games from CSV'],
    ['edit game', row, 'Edit game', 'Edit game #1'],
    ['preview', row, 'Preview posts', 'Preview: #1 England vs Croatia'],
  ])('%s is titled, takes focus, names every field and gives focus back on Escape', async (_name, view, button, title) => {
    render(view());
    const opener = openFrom(button);
    const dialog = screen.getByRole('dialog', { name: title });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(dialog.className).toContain('overflow-y-auto');
    expect(dialog.className).toContain('text-left');
    expect(unnamed(dialog)).toEqual([]);

    escape();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('starts a new tournament on the name field', async () => {
    render(<CreateTournamentButton />);
    openFrom('New Tournament');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Name')));
    for (const label of [/^Web address name/, /^Post Template/, 'Sport', 'Instagram', 'Facebook']) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
  });

  it('finds the game and settings fields by their labels', () => {
    render(table());
    openFrom('Add game');
    for (const label of ['Game number *', 'Round *', 'Group Name', 'Team A *', 'Team B *', /^Kick-off/, 'Venue City', 'Showing at venue', 'Showing Note', 'Booking URL']) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    cleanup();

    render(header());
    openFrom('Settings');
    for (const label of ['Name', /^House Rules/, /^Post Template/, 'API Key', 'Endpoint', 'Type the tournament name to delete it']) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    expect(screen.getByRole('group', { name: 'Platforms' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Status' })).toBeTruthy();
  });

  it('ties a failed save to the button that was pressed', async () => {
    actions.createFixture.mockResolvedValue({ success: false, error: 'That game number is taken.' });
    render(table());
    openFrom('Add game');
    fireEvent.change(screen.getByLabelText('Team A *'), { target: { value: 'Wales' } });
    fireEvent.change(screen.getByLabelText('Team B *'), { target: { value: 'Fiji' } });
    fireEvent.change(screen.getByLabelText(/^Kick-off/), { target: { value: '2027-06-17T19:00' } });
    const save = screen.getByRole('button', { name: 'Save' });
    fireEvent.click(save);
    const alert = await screen.findByRole('alert');
    expect(save.getAttribute('aria-describedby')).toBe(alert.id);
  });

  it('ties a failed change in the list to its checkbox', async () => {
    actions.toggleFixtureShowing.mockResolvedValue({ success: false, error: 'Could not change it.' });
    render(row());
    const box = screen.getByRole('checkbox', { name: 'Showing England vs Croatia' });
    fireEvent.click(box);
    const alert = await screen.findByRole('alert');
    expect(box.getAttribute('aria-describedby')).toBe(alert.id);
  });

  it('asks about a change on top of the edit window, and Escape closes only the question', async () => {
    actions.updateFixture.mockResolvedValue({ success: false, needsConfirm: { title: 'Remove 1 unsent post?', description: 'Facebook post.', confirmLabel: 'Save changes' } });
    render(row());
    openFrom('Edit game');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const asked = await screen.findByRole('dialog', { name: 'Remove 1 unsent post?' });
    await waitFor(() => expect(asked.contains(document.activeElement)).toBe(true));

    escape();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Remove 1 unsent post?' })).toBeNull());
    expect(await screen.findByText('Nothing was saved.')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Edit game #1' })).toBeTruthy();
    expect(actions.updateFixture).toHaveBeenCalledTimes(1);
  });
});

describe('the feed key questions', () => {
  it.each([
    ['Regenerate Key', 'Replace the feed key?', 'Replace key', actions.regenerateFeedApiKey],
    ['Disable Feed', 'Turn off the feed?', 'Turn off feed', actions.disableFeedApiKey],
  ])('%s is asked in the app, and only a yes does it', async (button, question, yes, action) => {
    const native = vi.fn(() => true);
    vi.stubGlobal('confirm', native);
    render(header());
    openFrom('Settings');

    fireEvent.click(screen.getByRole('button', { name: button }));
    const asked = await screen.findByRole('dialog', { name: question });
    const cancel = within(asked).getByRole('button', { name: 'Cancel' });
    // A real press starts with the pointer going down, which must not close the window under it.
    fireEvent.pointerDown(cancel, { button: 0 });
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: question })).toBeNull());
    expect(action).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: button }));
    const again = await screen.findByRole('dialog', { name: question });
    await waitFor(() => expect(again.contains(document.activeElement)).toBe(true));
    escape();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: question })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Tournament Settings' })).toBeTruthy();
    expect(action).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: button }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: question })).getByRole('button', { name: yes }));
    await waitFor(() => expect(action).toHaveBeenCalledWith('t-1'));
    expect(native).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe('dates and wording', () => {
  it('shows a kick-off in the list as a friendly London time', () => {
    render(row());
    expect(screen.getByText('Thu 17 Jun, 19:00')).toBeTruthy();
    expect(screen.getByText('vs').style.color).toBe('var(--c-ink-3)');
  });

  it('shows when a post will go as a friendly London time', async () => {
    render(row());
    openFrom('Preview posts');
    expect(await screen.findByText('Wed 16 Jun, 19:00')).toBeTruthy();
  });

  it('shows kick-off times in an import the same way, and says when one is not a date', async () => {
    render(table());
    openFrom('Import CSV');
    const csv = 'match_number,round,team_a,team_b,kick_off_at\n1,group_stage,Wales,Fiji,2027-06-17T18:00:00Z\n2,group_stage,Italy,Japan,soon';
    fireEvent.change(screen.getByLabelText('CSV file'), { target: { files: [new File([csv], 'games.csv')] } });
    expect(await screen.findByText('Thu 17 Jun, 19:00')).toBeTruthy();
    expect(screen.getByText('Not a valid date')).toBeTruthy();
  });

  it('names a refused import value in plain words', async () => {
    render(table());
    openFrom('Import CSV');
    const csv = 'match_number,round,team_a,team_b,kick_off_at\n1,group_stage,Wales,Fiji,2027-06-17';
    fireEvent.change(screen.getByLabelText('CSV file'), { target: { files: [new File([csv], 'games.csv')] } });
    expect((await screen.findAllByText(/^Kick-off: /)).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('CSV file').className).toContain('file:bg-[var(--c-orange)]');
  });

  it('says game in the settings window too', () => {
    render(header());
    openFrom('Settings');
    // The sample feed code reads the feed's own "fixtures" list, which is not shown.
    expect(screen.getByRole('dialog').textContent).not.toMatch(/fixture|match/i);
  });

  it('says game, never fixture or match', () => {
    render(<FixtureTable tournament={{ ...tournament, sport: 'rugby_union' }} fixtures={[]} canGenerate />);
    expect(document.body.textContent).not.toMatch(/fixture|match/i);
    openFrom('Add game');
    expect(screen.getByRole('dialog').textContent).not.toMatch(/fixture|match/i);
  });
});
