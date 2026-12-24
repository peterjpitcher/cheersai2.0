'use client';

import { useId, useState, useEffect, useRef } from 'react';
import { Loader2, Upload, AlertCircle } from 'lucide-react';
import type { TournamentFixture, TournamentSport } from '@/types/tournament';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { formatUkShortDateTime } from '@/lib/utils/date';
import { fixtureCreateSchema } from '@/lib/tournament/validation';
import { importFixtures, type ImportError, type ImportRow } from '@/app/actions/tournament';
import { callFailed } from '@/hooks/use-action';
import { readCsv } from '@/lib/tournament/csv';
import { useConfirmedChange } from './useConfirmedChange';
import { useToast } from '@/components/providers/toast-provider';

type ParsedRow = ImportRow & { rowNumber: number; error?: string };

interface ImportFixturesModalProps {
  open: boolean;
  onClose: () => void;
  tournamentId: string;
  sport?: TournamentSport;
  existingFixtures?: TournamentFixture[];
}

const VALID_ROUNDS = [
  'group_stage', 'round_of_32', 'round_of_16',
  'quarter_final', 'semi_final', 'third_place', 'final', 'league_round', 'placement_final',
];

/** What a refused value is called on screen. */
const FIELD_NAMES: Record<string, string> = {
  importKey: 'Import key', matchNumber: 'Game number', round: 'Round', groupName: 'Group name', teamA: 'Team A', teamB: 'Team B',
  kickOffAt: 'Kick-off', venueCity: 'Venue city', roundNumber: 'Round number', finalPosition: 'Final placing',
  plannedEndAt: 'Planned screening end', sourceUrl: 'Source web address', sourceCheckedAt: 'Source checked',
};

export function parseCSV(text: string): { rows: ParsedRow[]; headerError?: string } {
  const { records, error: fileError } = readCsv(text);
  if (fileError) return { rows: [], headerError: fileError };
  if (records.length < 2) return { rows: [], headerError: 'CSV must have a header row and at least one data row' };

  const header = records[0]!.cells.map((h) => h.toLowerCase());
  const required = ['match_number', 'round', 'team_a', 'team_b', 'kick_off_at'];
  const missing = required.filter((r) => !header.includes(r));
  if (missing.length) return { rows: [], headerError: `Missing columns: ${missing.join(', ')}` };

  const idx = (name: string): number => header.indexOf(name);

  const rows: ParsedRow[] = records.slice(1).map(({ line, cells }) => {
    if (cells.length !== header.length) {
      return { rowNumber: line, matchNumber: 0, round: '', teamA: '', teamB: '', kickOffAt: '', error: `Expected ${header.length} columns, found ${cells.length}` };
    }

    // undefined means no such column or a blank cell, so a saved value is kept.
    const value = (name: string): string | undefined => (idx(name) >= 0 ? cells[idx(name)] || undefined : undefined);
    const number = (name: string): number | undefined => {
      const text = value(name);
      return text === undefined ? undefined : Number(text);
    };
    let flagError: string | undefined;
    const flag = (name: string): boolean | undefined => {
      const text = value(name)?.toLowerCase();
      if (text === undefined) return undefined;
      if (['yes', 'y', '1', 'true'].includes(text)) return true;
      if (['no', 'n', '0', 'false'].includes(text)) return false;
      flagError = `${name} must be yes or no, not "${value(name)}"`;
      return undefined;
    };

    const matchNumber = Number(value('match_number') ?? '');
    const round = value('round') ?? '';
    const teamA = value('team_a') ?? '';
    const teamB = value('team_b') ?? '';
    const kickOffAt = value('kick_off_at') ?? '';

    let error: string | undefined;
    if (!Number.isInteger(matchNumber) || matchNumber < 1) error = 'Invalid game number';
    else if (!VALID_ROUNDS.includes(round)) error = `Invalid round: ${round}`;
    else if (!teamA) error = 'Team A is required';
    else if (!teamB) error = 'Team B is required';
    else if (!kickOffAt || isNaN(Date.parse(kickOffAt))) error = 'Invalid kick-off date';

    const row: ParsedRow = {
      rowNumber: line,
      importKey: value('import_key'),
      teamsConfirmed: flag('teams_confirmed'),
      roundNumber: number('round_number'),
      finalPosition: number('final_position'),
      plannedEndAt: value('planned_end_at'),
      sourceUrl: value('source_url'),
      sourceCheckedAt: value('source_checked_at'),
      matchNumber,
      round,
      groupName: value('group_name'),
      teamA,
      teamB,
      kickOffAt,
      venueCity: value('venue_city'),
      showing: flag('showing'),
      error,
    };
    error = row.error = error ?? flagError;
    for (const key of Object.keys(row) as Array<keyof ParsedRow>) if (row[key] === undefined) delete row[key];
    const validated = fixtureCreateSchema.safeParse(row);
    if (!error && !validated.success) row.error = validated.error.issues.map(issue => `${FIELD_NAMES[String(issue.path[0])] ?? 'Row'}: ${issue.message}`).join('; ');
    return row;
  });

  return { rows };
}

export function ImportFixturesModal({ open, onClose, tournamentId, sport, existingFixtures = [] }: ImportFixturesModalProps) {
  const [rows, setRows] = useState<ParsedRow[]>([]);
  const [headerError, setHeaderError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<{ imported: number; errors: ImportError[]; notice?: string } | null>(null);
  const { run, confirmDialog } = useConfirmedChange();
  const toast = useToast();
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    setRows([]);
    setHeaderError(null);
    setResult(null);
    setError(null);
  }, [open]);

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = ev.target?.result as string;
      const parsed = parseCSV(text);
      setHeaderError(parsed.headerError ?? null);
      setRows(parsed.rows.map(row => sport === 'rugby_union' && !row.importKey ? { ...row, error: 'Rugby requires import_key' } : row));
      setResult(null);
      setError(null);
    };
    reader.readAsText(file);
  }

  async function handleImport() {
    const valid = rows.filter((r) => !r.error);
    if (!valid.length) return;

    setImporting(true);
    setError(null);
    try {
      const res = await run((options) => importFixtures(tournamentId, valid, options));
      if (!res) return;
      if (!res.success) {
        setError(res.errors.map((failed) => (failed.row ? `Row ${failed.row}: ${failed.error}` : failed.error)).join(' ') || 'Import failed');
        return;
      }
      setResult({ imported: res.imported, errors: res.errors, notice: res.notice });
      if (res.notice) toast.success(res.notice);
      if (res.errors.length === 0 && !res.notice && errorCount === 0) {
        setTimeout(onClose, 1500);
      }
    } catch (err) {
      setError(callFailed(err));
    } finally {
      setImporting(false);
    }
  }

  const validCount = rows.filter((r) => !r.error).length;
  const errorCount = rows.filter((r) => r.error).length;

  return (
    <>
    {confirmDialog}
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        aria-describedby={undefined}
        className="block w-[calc(100%-1.5rem)] max-w-4xl text-left"
      >
        <DialogTitle className="mb-6 pr-10 leading-snug" style={{ color: 'var(--c-ink)' }}>
          Import games from CSV
        </DialogTitle>

        <div className="space-y-4">
          <div>
            <p
              className="text-sm mb-2"
              style={{ color: 'var(--c-ink-3)' }}
            >
              Upload a CSV with columns: match_number, round, team_a, team_b, kick_off_at. Optional: group_name, venue_city, showing, teams_confirmed, round_number, final_position, planned_end_at, source_url, source_checked_at. Rugby requires import_key. Rugby imports reset screening to unconfirmed and do not generate or send posts.
            </p>
            <input
              ref={fileRef}
              aria-label="CSV file"
              type="file"
              accept=".csv"
              onChange={handleFileChange}
              className="block w-full text-sm file:mr-4 file:rounded-md file:border-0 file:px-4 file:py-2 file:text-sm file:font-medium file:bg-[var(--c-orange)] file:text-white"
              style={{
                color: 'var(--c-ink-2)',
              }}
            />
          </div>

          {sport === 'rugby_union' && rows.length > 0 && <p className="text-sm">Preview: {rows.filter(row => !existingFixtures.some(fixture => fixture.importKey === row.importKey)).length} new, {rows.filter(row => existingFixtures.some(fixture => fixture.importKey === row.importKey)).length} updates. Games you already have are updated, not added twice.</p>}
          {headerError && (
            <div
              className="p-3 text-sm flex items-center gap-2"
              style={{
                borderRadius: 'var(--r-md)',
                backgroundColor: 'var(--c-claret-soft)',
                color: 'var(--c-claret)',
              }}
            >
              <AlertCircle className="h-4 w-4 flex-shrink-0" />
              {headerError}
            </div>
          )}

          {rows.length > 0 && !headerError && (
            <>
              <div className="text-sm" style={{ color: 'var(--c-ink-2)' }}>
                <span className="font-medium">{validCount}</span> ready to import,{' '}
                <span className="font-medium" style={{ color: 'var(--c-claret)' }}>
                  {errorCount}
                </span>{' '}
                with errors
              </div>
              {errorCount > 0 && (
                <ul className="max-h-40 list-disc overflow-y-auto pl-5 text-sm break-words" style={{ color: 'var(--c-claret)' }}>
                  {rows.filter((row) => row.error).map((row) => <li key={row.rowNumber}>Row {row.rowNumber}: {row.error}</li>)}
                </ul>
              )}

              <div
                className="overflow-auto max-h-64"
                style={{
                  borderRadius: 'var(--r-lg)',
                  border: '1px solid var(--c-line)',
                }}
              >
                <table className="w-full text-xs">
                  <thead className="sticky top-0" style={{ backgroundColor: 'var(--c-paper-2)' }}>
                    <tr>
                      <th className="eyebrow px-2 py-1 text-left">Row</th>
                      <th className="eyebrow px-2 py-1 text-left">#</th>
                      <th className="eyebrow px-2 py-1 text-left">Round</th>
                      <th className="eyebrow px-2 py-1 text-left">Team A</th>
                      <th className="eyebrow px-2 py-1 text-left">Team B</th>
                      <th className="eyebrow px-2 py-1 text-left">Kick-off</th>
                      <th className="eyebrow px-2 py-1 text-left">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, i) => (
                      <tr
                        key={i}
                        style={{
                          backgroundColor: row.error
                            ? 'var(--c-claret-soft)'
                            : i % 2 === 0
                              ? 'var(--c-card)'
                              : 'var(--c-paper)',
                          borderBottom: '1px solid var(--c-line)',
                        }}
                      >
                        <td className="px-2 py-1" style={{ color: 'var(--c-ink-2)' }}>{row.rowNumber}</td>
                        <td className="px-2 py-1" style={{ color: 'var(--c-ink-2)' }}>{row.matchNumber}</td>
                        <td className="px-2 py-1" style={{ color: 'var(--c-ink-2)' }}>{row.round}</td>
                        <td className="px-2 py-1" style={{ color: 'var(--c-ink)' }}>{row.teamA}</td>
                        <td className="px-2 py-1" style={{ color: 'var(--c-ink)' }}>{row.teamB}</td>
                        <td className="px-2 py-1" style={{ color: 'var(--c-ink-2)' }}>
                          {row.kickOffAt ? formatUkShortDateTime(row.kickOffAt) || 'Not a valid date' : ''}
                        </td>
                        <td className="px-2 py-1">
                          {row.error ? (
                            <span style={{ color: 'var(--c-claret)' }}>{row.error}</span>
                          ) : (
                            <span style={{ color: 'var(--c-status-posted-fg)' }}>OK</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {result && (
            <div
              className="p-3 text-sm"
              style={{
                borderRadius: 'var(--r-md)',
                backgroundColor: 'var(--c-status-posted-bg)',
                color: 'var(--c-status-posted-fg)',
              }}
            >
              Imported {result.imported} {result.imported === 1 ? 'game' : 'games'}.{result.errors.length > 0 && ` ${result.errors.length} ${result.errors.length === 1 ? 'row was' : 'rows were'} not imported:`}
              {result.errors.length > 0 && (
                <ul className="mt-1 list-disc pl-5" style={{ color: 'var(--c-claret)' }}>
                  {result.errors.map((failed) => <li key={`${failed.row}-${failed.error}`}>Row {failed.row}: {failed.error}</li>)}
                </ul>
              )}
              {result.notice && <p className="mt-1">{result.notice}</p>}
            </div>
          )}

          {error && (
            <div
              id={`${id}-error`}
              role="alert"
              className="p-3 text-sm"
              style={{
                borderRadius: 'var(--r-md)',
                backgroundColor: 'var(--c-claret-soft)',
                color: 'var(--c-claret)',
              }}
            >
              {error}
            </div>
          )}
        </div>

        <div className="mt-6 flex justify-end gap-3">
          <button
            onClick={onClose}
            className="min-h-11 px-4 py-2 text-sm transition-colors"
            style={{
              color: 'var(--c-ink-3)',
              borderRadius: 'var(--r-md)',
            }}
          >
            Cancel
          </button>
          <button
            onClick={handleImport}
            aria-describedby={error ? `${id}-error` : undefined}
            disabled={importing || validCount === 0 || !!result}
            className="inline-flex min-h-11 items-center gap-2 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 transition-colors"
            style={{
              backgroundColor: 'var(--c-orange)',
              borderRadius: 'var(--r-md)',
            }}
          >
            {importing && <Loader2 className="h-4 w-4 animate-spin" />}
            <Upload className="h-4 w-4" />
            Import {validCount} {validCount === 1 ? 'game' : 'games'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
    </>
  );
}
