'use client';

import { useState } from 'react';
import { Loader2, Settings } from 'lucide-react';
import type { Tournament, TournamentFixture } from '@/types/tournament';
import { bulkGenerateAction } from '@/app/actions/tournament';
import { PreconditionWarning } from './PreconditionWarning';
import { TournamentSettingsModal } from './TournamentSettingsModal';
import { callFailed } from '@/hooks/use-action';

interface TournamentHeaderProps {
  tournament: Tournament;
  fixtures: TournamentFixture[];
  preconditionsMissing: string[];
}

export function TournamentHeader({
  tournament,
  fixtures,
  preconditionsMissing,
}: TournamentHeaderProps) {
  const [generating, setGenerating] = useState(false);
  const [result, setResult] = useState<{
    generated?: number;
    failures: string[];
  } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const totalFixtures = fixtures.length;
  const showingCount = fixtures.filter((f) => f.showing).length;
  const confirmedCount = fixtures.filter((f) => f.teamsConfirmed).length;
  const generatedCount = fixtures.filter((f) => f.contentGenerated).length;
  const eligibleCount = fixtures.filter(
    (f) => f.showing && f.teamsConfirmed && !f.contentGenerated,
  ).length;

  const canGenerate = preconditionsMissing.length === 0 && eligibleCount > 0;

  function gameName(fixtureId: string): string {
    const game = fixtures.find((f) => f.id === fixtureId);
    return game ? `${game.teamA} vs ${game.teamB}` : 'A game';
  }

  async function handleBulkGenerate() {
    if (!canGenerate || generating) return;
    setGenerating(true);
    setResult(null);

    try {
      const res = await bulkGenerateAction(tournament.id);
      if (res.success) {
        setResult({
          generated: res.generated,
          failures: (res.errors ?? []).map(({ fixtureId, error }) => `${gameName(fixtureId)}: ${error}`),
        });
      } else {
        setResult({ failures: [res.error ?? 'Generation failed'] });
      }
    } catch (err) {
      setResult({ failures: [callFailed(err)] });
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="mb-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between mb-4">
        <div>
          <h1
            className="text-2xl font-bold"
            style={{ color: 'var(--c-ink)' }}
          >
            {tournament.name}
          </h1>
          <div
            className="flex flex-wrap gap-4 mt-2 text-sm"
            style={{ color: 'var(--c-ink-3)' }}
          >
            <span>
              {showingCount}/{totalFixtures} showing
            </span>
            <span>{confirmedCount} confirmed</span>
            <span>{generatedCount} with posts</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setSettingsOpen(true)}
            className="inline-flex min-h-11 items-center gap-2 px-3 py-2 text-sm font-medium transition-colors"
            style={{
              backgroundColor: 'var(--c-paper-2)',
              color: 'var(--c-ink-2)',
              borderRadius: 'var(--r-md)',
            }}
          >
            <Settings className="h-4 w-4" />
            Settings
          </button>

          <button
            onClick={handleBulkGenerate}
            disabled={!canGenerate || generating}
            className="inline-flex min-h-11 items-center gap-2 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            style={{
              backgroundColor: 'var(--c-orange)',
              borderRadius: 'var(--r-md)',
            }}
            title={
              !canGenerate
                ? preconditionsMissing.length > 0
                  ? 'Fix preconditions first'
                  : 'No games ready'
                : `Generate content for ${eligibleCount} ${eligibleCount === 1 ? 'game' : 'games'}`
            }
          >
            {generating && <Loader2 className="h-4 w-4 animate-spin" />}
            Generate All ({eligibleCount})
          </button>
        </div>
      </div>

      <PreconditionWarning missing={preconditionsMissing} />

      {result && (
        <div
          role="status"
          className="p-3 text-sm break-words"
          style={{
            borderRadius: 'var(--r-md)',
            backgroundColor: result.failures.length
              ? 'var(--c-claret-soft)'
              : 'var(--c-paper-2)',
            color: result.failures.length
              ? 'var(--c-claret)'
              : 'var(--c-ink-2)',
          }}
        >
          {result.generated !== undefined && `Created posts for ${result.generated} ${result.generated === 1 ? 'game' : 'games'}.`}
          {result.generated !== undefined && result.failures.length > 0 && ` ${result.failures.length} could not be created.`}
          {result.failures.length > 0 && (
            <ul className="mt-1 list-disc pl-5 text-xs">
              {result.failures.map((failure, index) => <li key={index}>{failure}</li>)}
            </ul>
          )}
        </div>
      )}

      <TournamentSettingsModal
        tournament={tournament}
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
    </div>
  );
}
