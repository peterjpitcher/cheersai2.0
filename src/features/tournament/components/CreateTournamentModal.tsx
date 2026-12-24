'use client';

import { useId, useState, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { createTournament } from '@/app/actions/tournament';
import { TournamentScheduleDefault, parsePostLeadHours } from './TournamentScheduleDefault';
import { callFailed } from '@/hooks/use-action';

interface CreateTournamentModalProps {
  open: boolean;
  onClose: () => void;
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export function CreateTournamentModal({ open, onClose }: CreateTournamentModalProps) {
  const router = useRouter();
  const nameRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const [sport, setSport] = useState<'football' | 'rugby_union'>('football');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugManual, setSlugManual] = useState(false);
  const [postTemplate, setPostTemplate] = useState(
    '⚽ {team_a} vs {team_b}\n📅 {date} at {time}\n\n{house_rules}\n\n{booking_url}',
  );
  const [platforms, setPlatforms] = useState<string[]>(['instagram', 'facebook']);
  const [postLeadHours, setPostLeadHours] = useState('24');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function handleNameChange(value: string) {
    setName(value);
    if (!slugManual) setSlug(slugify(value));
  }

  function togglePlatform(platform: string) {
    setPlatforms((prev) =>
      prev.includes(platform) ? prev.filter((p) => p !== platform) : [...prev, platform],
    );
  }

  async function handleCreate() {
    const leadHours = parsePostLeadHours(postLeadHours);
    if (leadHours === null) return;
    setSaving(true);
    setError(null);
    try {
      const result = await createTournament({
        sport,
        name,
        slug,
        postTemplate,
        platforms,
        postLeadHours: leadHours,
      });
      if (!result.success) {
        setError(result.error ?? 'Failed to create tournament');
      } else if (result.tournamentId) {
        onClose();
        router.push(`/tournaments/${result.tournamentId}`);
      }
    } catch (err) {
      setError(callFailed(err));
    } finally {
      setSaving(false);
    }
  }

  const canCreate = parsePostLeadHours(postLeadHours) !== null && name.trim().length > 0 && slug.length > 0 && postTemplate.trim().length > 0 && platforms.length > 0;

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        aria-describedby={undefined}
        className="block w-[calc(100%-1.5rem)] max-w-lg text-left"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          nameRef.current?.focus();
        }}
      >
        <DialogTitle className="mb-6 pr-10 leading-snug" style={{ color: 'var(--c-ink)' }}>
          New Tournament
        </DialogTitle>

        <div className="space-y-4">
          <label className="block text-sm">Sport<select className="min-h-11 block w-full p-2 text-base sm:text-sm" value={sport} onChange={event => { setSport(event.target.value as 'football' | 'rugby_union'); setPostTemplate('{team_a} v {team_b}\n{date} at {time}\n{booking_url}'); }}><option value="football">Football</option><option value="rugby_union">Rugby union</option></select></label>
          <div>
            <label
              htmlFor={`${id}-name`}
              className="block text-sm font-medium mb-1"
              style={{ color: 'var(--c-ink)' }}
            >
              Name
            </label>
            <input
              id={`${id}-name`}
              ref={nameRef}
              type="text"
              value={name}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder="e.g. FIFA World Cup 2026"
              className="min-h-11 w-full px-3 py-2 text-base sm:text-sm"
              style={{
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-line)',
                color: 'var(--c-ink)',
              }}
            />
          </div>

          <div>
            <label
              htmlFor={`${id}-slug`}
              className="block text-sm font-medium mb-1"
              style={{ color: 'var(--c-ink)' }}
            >
              Web address name
            </label>
            <input
              type="text"
              id={`${id}-slug`}
              aria-describedby={`${id}-slug-help`}
              value={slug}
              onChange={(e) => {
                setSlug(e.target.value);
                setSlugManual(true);
              }}
              placeholder="world-cup-2026"
              className="min-h-11 w-full px-3 py-2 text-base sm:text-sm mono"
              style={{
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-line)',
                color: 'var(--c-ink)',
              }}
            />
            <p
              id={`${id}-slug-help`}
              className="text-xs mt-1"
              style={{ color: 'var(--c-ink-3)' }}
            >
              Used in web addresses, so small letters, numbers and hyphens only. Filled in from the name.
            </p>
          </div>

          <div>
            <label
              htmlFor={`${id}-template`}
              className="block text-sm font-medium mb-1"
              style={{ color: 'var(--c-ink)' }}
            >
              Post Template{' '}
              <span style={{ color: 'var(--c-ink-3)' }}>({postTemplate.length}/500)</span>
            </label>
            {sport === 'rugby_union' && <p className="text-xs mb-2" style={{ color: 'var(--c-ink-3)' }}>Rugby posts use fixed wording from verified game, opening and kitchen details. This custom template and house rules apply to football posts only.</p>}
            <textarea
              id={`${id}-template`}
              aria-describedby={`${id}-template-help`}
              value={postTemplate}
              onChange={(e) => setPostTemplate(e.target.value.slice(0, 500))}
              className="min-h-11 w-full px-3 py-2 text-base sm:text-sm h-28 resize-none mono"
              style={{
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-line)',
                color: 'var(--c-ink)',
              }}
              maxLength={500}
            />
            <p
              id={`${id}-template-help`}
              className="text-xs mt-1"
              style={{ color: 'var(--c-ink-3)' }}
            >
              Placeholders: {'{team_a}'}, {'{team_b}'}, {'{date}'}, {'{time}'}, {'{group_round}'}, {'{house_rules}'}, {'{booking_url}'}
            </p>
          </div>

          <TournamentScheduleDefault value={postLeadHours} onChange={setPostLeadHours} />

          <fieldset>
            <legend
              className="block text-sm font-medium mb-2"
              style={{ color: 'var(--c-ink)' }}
            >
              Platforms
            </legend>
            <div className="flex gap-4">
              {(['instagram', 'facebook'] as const).map((p) => (
                <label
                  key={p}
                  className="flex min-h-11 items-center gap-2 text-sm"
                  style={{ color: 'var(--c-ink-2)' }}
                >
                  <input
                    type="checkbox"
                    checked={platforms.includes(p)}
                    onChange={() => togglePlatform(p)}
                    className="rounded"
                    style={{ borderColor: 'var(--c-line-2)' }}
                  />
                  {p.charAt(0).toUpperCase() + p.slice(1)}
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        {error && (
          <div
            id={`${id}-error`}
            role="alert"
            className="mt-4 p-3 text-sm"
            style={{
              borderRadius: 'var(--r-md)',
              backgroundColor: 'var(--c-claret-soft)',
              color: 'var(--c-claret)',
            }}
          >
            {error}
          </div>
        )}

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
            onClick={handleCreate}
            aria-describedby={error ? `${id}-error` : undefined}
            disabled={saving || !canCreate}
            className="min-h-11 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 transition-colors"
            style={{
              backgroundColor: 'var(--c-orange)',
              borderRadius: 'var(--r-md)',
            }}
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Create Tournament
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
