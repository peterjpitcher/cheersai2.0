'use client';

import { useState, useRef } from 'react';
import { Loader2, Pencil, Trash2, Eye, Sparkles } from 'lucide-react';
import { useRouter } from 'next/navigation';
import type { Tournament, TournamentFixture, FixtureContentStatus } from '@/types/tournament';
import {
  saveAndGenerateFixture,
  updateFixture,
  toggleFixtureShowing,
  publishNowFixture,
  deleteFixture,
} from '@/app/actions/tournament';
import { FixtureModal } from './FixtureModal';
import { FixturePreviewModal } from './FixturePreviewModal';
import type { FixtureFormData } from './FixtureModal';
import { areBothTeamsConfirmed } from '@/lib/tournament/placeholder';
import { StatusBadge } from './StatusBadge';
import { callFailed } from '@/hooks/use-action';
import { useConfirmedChange } from './useConfirmedChange';
import { useToast } from '@/components/providers/toast-provider';
import { STACKED_CELL, STACKED_ROW, STACKED_WIDE_CELL } from '@/lib/campaigns/display';

interface FixtureRowProps {
  fixture: TournamentFixture;
  tournament: Tournament;
  contentStatus: FixtureContentStatus;
  canGenerate: boolean;
  even?: boolean;
}

export function FixtureRow({
  fixture,
  tournament,
  contentStatus,
  canGenerate,
  even = false,
}: FixtureRowProps) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [teamA, setTeamA] = useState(fixture.teamA);
  const [teamB, setTeamB] = useState(fixture.teamB);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const { run, confirm, confirmDialog } = useConfirmedChange();
  const [previewOpen, setPreviewOpen] = useState(false);
  const teamARef = useRef<HTMLInputElement>(null);
  const toast = useToast();
  // The revision the owner started editing from, so a change made meanwhile is caught.
  const [editRevision, setEditRevision] = useState(fixture.contentRevision);

  function startEditing(): void {
    setEditRevision(fixture.contentRevision);
    setEditing(true);
  }

  /** What happened to the posts, kept in the row and announced. */
  function tell(message: string | undefined): void {
    setNotice(message ?? null);
    if (message) toast.success(message);
  }

  const isModified = teamA !== fixture.teamA || teamB !== fixture.teamB;
  const autoConfirmed = areBothTeamsConfirmed(teamA, teamB);
  const canSaveAndGenerate =
    canGenerate && fixture.showing && autoConfirmed && isModified;
  const canGenerateFixture =
    canGenerate
    && fixture.showing
    && fixture.teamsConfirmed
    && !editing
    && (contentStatus === 'ready' || contentStatus === 'blocked');

  const kickOff = new Date(fixture.kickOffAt);
  const dateStr = kickOff.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    timeZone: 'Europe/London',
  });
  const timeStr = kickOff.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Europe/London',
  });

  const roundLabel =
    fixture.groupName ??
    fixture.round
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());

  // Determine if this is the next upcoming fixture
  const isNext = contentStatus === 'ready' && fixture.showing && fixture.teamsConfirmed;

  /** Say why, and redraw: part of the work may have been done before it stopped. */
  function failed(message: string): void {
    setError(message);
    router.refresh();
  }

  async function handleSaveAndGenerate() {
    setLoading(true);
    setError(null);
    try {
      const result = await saveAndGenerateFixture(tournament.id, fixture.id, {
        teamA,
        teamB,
        teamsConfirmed: autoConfirmed,
        showing: fixture.showing,
        showingNote: fixture.showingNote,
        bookingUrl: fixture.bookingUrl,
        kickOffAt: fixture.kickOffAt,
        contentRevision: editRevision,
      });
      if (!result.success) {
        failed(result.error ?? 'Generation failed');
      }
      tell(result.notice);
      setEditing(false);
    } catch (err) {
      failed(callFailed(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleGenerateFixture() {
    if (!canGenerateFixture) return;

    setLoading(true);
    setError(null);
    try {
      const result = await saveAndGenerateFixture(tournament.id, fixture.id, {
        matchNumber: fixture.matchNumber,
        round: fixture.round,
        groupName: fixture.groupName,
        teamA: fixture.teamA,
        teamB: fixture.teamB,
        teamsConfirmed: fixture.teamsConfirmed,
        showing: fixture.showing,
        showingNote: fixture.showingNote,
        bookingUrl: fixture.bookingUrl,
        kickOffAt: fixture.kickOffAt,
        venueCity: fixture.venueCity,
      });

      if (!result.success) {
        failed(result.error ?? 'Generation failed');
        return;
      }

      tell(result.notice);
      router.refresh();
    } catch (err) {
      failed(callFailed(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleSaveOnly() {
    setLoading(true);
    setError(null);
    try {
      const result = await run((options) => updateFixture(tournament.id, fixture.id, {
        teamA,
        teamB,
        teamsConfirmed: autoConfirmed,
        showing: fixture.showing,
        showingNote: fixture.showingNote,
        bookingUrl: fixture.bookingUrl,
        kickOffAt: fixture.kickOffAt,
        contentRevision: editRevision,
      }, options));
      // Said no to the question: keep what was typed.
      if (!result) return;
      if (!result.success) {
        failed(result.error ?? 'Save failed');
      }
      tell(result.notice);
      setEditing(false);
    } catch (err) {
      failed(callFailed(err));
    } finally {
      setLoading(false);
    }
  }

  async function handleToggleShowing() {
    setLoading(true);
    setError(null);
    try {
      const result = await run((options) => toggleFixtureShowing(tournament.id, fixture.id, !fixture.showing, options));
      if (!result) return;
      if (!result.success) {
        failed(result.error ?? 'Update failed');
      }
      tell(result.notice);
    } catch (err) {
      failed(callFailed(err));
    } finally {
      setLoading(false);
    }
  }

  async function handlePublishNow() {
    setLoading(true);
    setError(null);
    try {
      const result = await publishNowFixture(tournament.id, fixture.id);
      if (!result.success) {
        failed(result.error ?? 'Publish failed');
        return;
      }
      tell(result.notice);
      router.refresh();
    } catch (err) {
      failed(callFailed(err));
    } finally {
      setLoading(false);
    }
  }

  /** Everything the edit window collected, including a rugby game's screening details. */
  function editPayload(data: FixtureFormData) {
    return {
      ...data,
      groupName: data.groupName || null,
      showingNote: data.showingNote || null,
      bookingUrl: data.bookingUrl || null,
      venueCity: data.venueCity || null,
    };
  }

  async function handleEditSave(data: FixtureFormData): Promise<{ success: boolean; error?: string }> {
    const result = await run((options) => updateFixture(tournament.id, fixture.id, editPayload(data), options));
    // Said no to the question: the form stays open, with nothing saved.
    if (!result) return { success: false, error: 'Nothing was saved.' };
    tell(result.notice);
    return result;
  }

  async function handleEditSaveAndGenerate(data: FixtureFormData): Promise<{ success: boolean; error?: string }> {
    const result = await saveAndGenerateFixture(tournament.id, fixture.id, editPayload(data));
    if (result.success) tell(result.notice);
    if (result.success || !result.saved) return result;
    // The game is saved, so the window's copy is out of date: close it and say why here.
    const message = `The game was saved. ${result.error ?? 'Its posts could not be created.'}`;
    setError(message);
    toast.error(message);
    return { success: true };
  }

  async function handleDelete() {
    const yes = await confirm({
      title: `Delete game #${fixture.matchNumber}?`,
      description: `${fixture.teamA} vs ${fixture.teamB} will be deleted. Its unsent posts are cancelled and removed. Posts already published stay.`,
      confirmLabel: 'Delete game',
    });
    if (!yes) return;
    setLoading(true);
    setError(null);
    try {
      const result = await deleteFixture(tournament.id, fixture.id);
      if (!result.success) {
        failed(result.error ?? 'Delete failed');
      }
    } catch (err) {
      failed(callFailed(err));
    } finally {
      setLoading(false);
    }
  }

  // Row background: modified > error > "next" highlight > alternating tint
  let rowBg = even ? 'var(--c-card)' : 'var(--c-paper)';
  if (isNext) rowBg = 'var(--c-orange-soft)';
  if (error) rowBg = 'var(--c-claret-soft)';
  if (isModified) rowBg = 'var(--c-orange-tint)';

  return (
    <tr
      className={STACKED_ROW}
      style={{
        backgroundColor: rowBg,
        borderBottom: '1px solid var(--c-line)',
      }}
    >
      <td
        data-label="Game"
        className={`px-3 py-2 mono text-xs ${STACKED_CELL}`}
        style={{ color: 'var(--c-ink-3)' }}
      >
        {fixture.matchNumber}
      </td>
      <td data-label="Date and time" className={`px-3 py-2 ${STACKED_CELL}`}>
        <div className="text-xs" style={{ color: 'var(--c-ink-3)' }}>
          {dateStr}
        </div>
        <div
          className="mono font-medium"
          style={{ color: 'var(--c-ink)' }}
        >
          {timeStr}
        </div>
      </td>
      <td data-label="Team A" className={`px-3 py-2 max-md:col-span-2 ${STACKED_CELL}`}>
        {editing ? (
          <input
            ref={teamARef}
            aria-label="Team A"
            type="text"
            value={teamA}
            onChange={(e) => setTeamA(e.target.value)}
            className="min-h-11 w-full px-2 py-1 text-base sm:text-sm"
            style={{
              borderRadius: 'var(--r-sm)',
              border: '1px solid var(--c-line-2)',
            }}
            maxLength={50}
          />
        ) : (
          <button
            onClick={() => {
              startEditing();
              setTimeout(() => teamARef.current?.focus(), 0);
            }}
            className="min-h-11 text-left transition-colors w-full"
            style={{ color: 'var(--c-ink)' }}
          >
            {fixture.teamA}
          </button>
        )}
      </td>
      <td
        className="px-3 py-2 text-center text-xs max-md:hidden"
        style={{ color: 'var(--c-ink-4)' }}
      >
        vs
      </td>
      <td data-label="Team B" className={`px-3 py-2 max-md:col-span-2 ${STACKED_CELL}`}>
        {editing ? (
          <input
            aria-label="Team B"
            type="text"
            value={teamB}
            onChange={(e) => setTeamB(e.target.value)}
            className="min-h-11 w-full px-2 py-1 text-base sm:text-sm"
            style={{
              borderRadius: 'var(--r-sm)',
              border: '1px solid var(--c-line-2)',
            }}
            maxLength={50}
          />
        ) : (
          <button
            onClick={startEditing}
            className="min-h-11 text-left transition-colors w-full"
            style={{ color: 'var(--c-ink)' }}
          >
            {fixture.teamB}
          </button>
        )}
      </td>
      <td
        data-label="Round"
        className={`px-3 py-2 text-xs ${STACKED_CELL}`}
        style={{ color: 'var(--c-ink-3)' }}
      >
        {roundLabel}
      </td>
      <td data-label="Showing" className={`px-3 py-2 text-center ${STACKED_CELL}`}>
        <label className="inline-flex min-h-11 min-w-11 items-center justify-center">
          <input
            type="checkbox"
            aria-label={`Showing ${fixture.teamA} vs ${fixture.teamB}`}
            checked={fixture.showing}
            onChange={handleToggleShowing}
            disabled={loading}
            className="h-5 w-5 rounded"
            style={{ borderColor: 'var(--c-line-2)' }}
          />
        </label>
      </td>
      <td data-label="Status" className={`px-3 py-2 text-center ${STACKED_CELL}`}>
        <StatusBadge status={contentStatus} />
      </td>
      <td className={`px-3 py-2 text-right ${STACKED_WIDE_CELL}`}>
        <div className="flex flex-wrap items-center justify-end gap-1 max-md:justify-start max-md:gap-2">
          {loading && (
            <Loader2
              className="h-4 w-4 animate-spin"
              style={{ color: 'var(--c-ink-4)' }}
            />
          )}

            <>
              {editing && isModified && (
                <>
                  <button
                    onClick={handleSaveOnly}
                    disabled={loading}
                    className="min-h-11 px-2 py-1 text-xs disabled:opacity-50 transition-colors"
                    style={{
                      backgroundColor: 'var(--c-paper-2)',
                      color: 'var(--c-ink-2)',
                      borderRadius: 'var(--r-sm)',
                    }}
                  >
                    Save
                  </button>
                  {canSaveAndGenerate && (
                    <button
                      onClick={handleSaveAndGenerate}
                      disabled={loading}
                      className="min-h-11 px-2 py-1 text-xs text-white disabled:opacity-50 transition-colors"
                      style={{
                        backgroundColor: 'var(--c-orange)',
                        borderRadius: 'var(--r-sm)',
                      }}
                    >
                      Save & Generate
                    </button>
                  )}
                </>
              )}

              {editing && !isModified && (
                <button
                  onClick={() => setEditing(false)}
                  className="min-h-11 px-2 py-1 text-xs"
                  style={{
                    color: 'var(--c-ink-3)',
                    borderRadius: 'var(--r-sm)',
                  }}
                >
                  Cancel
                </button>
              )}

              {!editing && (
                <>
                  <button
                    onClick={() => setEditOpen(true)}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 transition-colors max-md:px-3"
                    style={{
                      color: 'var(--c-ink-3)',
                      borderRadius: 'var(--r-sm)',
                    }}
                    aria-label="Edit game"
                    title="Edit game"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span className="text-xs md:hidden">Edit</span>
                  </button>
                  <button
                    onClick={handleDelete}
                    disabled={loading}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 transition-colors max-md:px-3"
                    style={{
                      color: 'var(--c-ink-3)',
                      borderRadius: 'var(--r-sm)',
                    }}
                    aria-label="Delete game"
                    title="Delete game"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span className="text-xs md:hidden">Delete</span>
                  </button>
                  {fixture.contentGenerated && (
                    <button
                      onClick={() => setPreviewOpen(true)}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 transition-colors max-md:px-3"
                      style={{
                        color: 'var(--c-ink-3)',
                        borderRadius: 'var(--r-sm)',
                      }}
                      aria-label="Preview posts"
                      title="Preview posts"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      <span className="text-xs md:hidden">Preview</span>
                    </button>
                  )}
                  {canGenerateFixture && (
                    <button
                      onClick={handleGenerateFixture}
                      disabled={loading}
                      className="inline-flex min-h-11 items-center gap-1 px-2 py-1 text-xs text-white disabled:opacity-50 transition-colors"
                      style={{
                        backgroundColor: 'var(--c-orange)',
                        borderRadius: 'var(--r-sm)',
                      }}
                      title="Generate posts for this game"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {fixture.contentGenerated ? 'Regenerate' : 'Generate'}
                    </button>
                  )}
                  {contentStatus === 'past_due' && (
                    <button
                      onClick={handlePublishNow}
                      disabled={loading}
                      className="min-h-11 px-2 py-1 text-xs text-white disabled:opacity-50 transition-colors"
                      style={{
                        backgroundColor: 'var(--c-orange)',
                        borderRadius: 'var(--r-sm)',
                      }}
                    >
                      Publish Now
                    </button>
                  )}
                </>
              )}
            </>

          {notice && (
            <span role="status" className="text-xs ml-1 max-md:ml-0 max-md:basis-full max-md:text-left max-md:text-sm" style={{ color: 'var(--c-ink-2)' }}>
              {notice}
            </span>
          )}

          {error && (
            <span
              role="alert"
              className="text-xs ml-1 max-md:ml-0 max-md:basis-full max-md:text-left max-md:text-sm"
              style={{ color: 'var(--c-claret)' }}
            >
              {error}
            </span>
          )}
        </div>

        {confirmDialog}
        <FixtureModal
          sport={tournament.sport}
          tournamentId={tournament.id}
          open={editOpen}
          onClose={() => setEditOpen(false)}
          onSave={handleEditSave}
          onSaveAndGenerate={canGenerate ? handleEditSaveAndGenerate : undefined}
          title={`Edit game #${fixture.matchNumber}`}
          initial={{
            ...fixture,
            matchNumber: fixture.matchNumber,
            round: fixture.round,
            groupName: fixture.groupName ?? '',
            teamA: fixture.teamA,
            teamB: fixture.teamB,
            kickOffAt: fixture.kickOffAt,
            venueCity: fixture.venueCity ?? '',
            showing: fixture.showing,
            showingNote: fixture.showingNote ?? '',
            bookingUrl: fixture.bookingUrl ?? '',
            teamsConfirmed: fixture.teamsConfirmed,
          }}
        />
        <FixturePreviewModal
          open={previewOpen}
          onClose={() => setPreviewOpen(false)}
          tournamentId={tournament.id}
          fixtureId={fixture.id}
          fixtureLabel={`#${fixture.matchNumber} ${fixture.teamA} vs ${fixture.teamB}`}
        />
      </td>
    </tr>
  );
}
