'use client';

import { useId, useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2, Check, Copy, Eye, EyeOff, RefreshCw, Code } from 'lucide-react';
import type { Tournament } from '@/types/tournament';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import {
  updateTournament,
  updateTournamentStatus,
  deleteTournament,
  regenerateFeedApiKey,
  disableFeedApiKey,
} from '@/app/actions/tournament';
import { TournamentImageUploads } from './TournamentImageUploads';
import { TournamentScheduleDefault, parsePostLeadHours } from './TournamentScheduleDefault';
import type { MetaPlatform } from '@/lib/platforms/registry';
import { callFailed } from '@/hooks/use-action';
import { useConfirmedChange } from './useConfirmedChange';
import { useToast } from '@/components/providers/toast-provider';

interface TournamentSettingsModalProps {
  tournament: Tournament;
  open: boolean;
  onClose: () => void;
}

export function TournamentSettingsModal({
  tournament,
  open,
  onClose,
}: TournamentSettingsModalProps) {
  const [name, setName] = useState(tournament.name);
  const [houseRulesText, setHouseRulesText] = useState(tournament.houseRulesText ?? '');
  const [postTemplate, setPostTemplate] = useState(tournament.postTemplate);
  const [postLeadHours, setPostLeadHours] = useState(String(tournament.postLeadHours));
  const [platforms, setPlatforms] = useState(tournament.platforms);
  const [saving, setSaving] = useState(false);
  const [imagesUploading, setImagesUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { run, confirm, confirmDialog } = useConfirmedChange();
  const toast = useToast();
  const id = useId();

  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);
  const router = useRouter();
  const [feedApiKey, setFeedApiKey] = useState(tournament.feedApiKey);
  const [feedKeyVisible, setFeedKeyVisible] = useState(false);
  const [feedLoading, setFeedLoading] = useState(false);
  const [feedCopied, setFeedCopied] = useState<'key' | 'url' | 'snippet' | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(tournament.name);
    setHouseRulesText(tournament.houseRulesText ?? '');
    setPostTemplate(tournament.postTemplate);
    setPostLeadHours(String(tournament.postLeadHours));
    setPlatforms(tournament.platforms);
    setFeedApiKey(tournament.feedApiKey);
    setFeedKeyVisible(false);
    setFeedCopied(null);
    setError(null);
    setNotice(null);
    setDeleteConfirm('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tournament.id]);

  async function handleSave() {
    const leadHours = parsePostLeadHours(postLeadHours);
    if (leadHours === null) return;
    setSaving(true);
    setError(null);
    try {
      const result = await updateTournament(tournament.id, {
        name,
        houseRulesText: houseRulesText || null,
        postTemplate,
        postLeadHours: leadHours,
        platforms,
      });
      if (!result.success) {
        setError(result.error ?? 'Failed to save');
        return;
      }

      onClose();
    } catch (err) {
      setError(callFailed(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleStatusChange(status: 'draft' | 'active' | 'archived') {
    setSaving(true);
    setError(null);
    try {
      const result = await run((options) => updateTournamentStatus(tournament.id, status, options));
      if (!result) return;
      if (!result.success) {
        setError(result.error ?? 'Failed to change status');
        return;
      }
      // The window stays open, so nothing typed here is lost.
      setNotice(`Status changed to ${status}. ${result.notice ?? ''}`.trim());
      if (result.notice) toast.success(result.notice);
    } catch (err) {
      setError(callFailed(err));
    } finally {
      setSaving(false);
    }
  }

  function togglePlatform(platform: MetaPlatform) {
    setPlatforms((prev) =>
      prev.includes(platform)
        ? prev.filter((p) => p !== platform)
        : [...prev, platform],
    );
  }

  async function handleGenerateFeedKey() {
    if (feedApiKey) {
      const confirmed = await confirm({
        title: 'Replace the feed key?',
        description: 'The current key stops working straight away. Any website still using it stops getting your games until you give it the new key.',
        confirmLabel: 'Replace key',
      });
      if (!confirmed) return;
    }
    setFeedLoading(true);
    setError(null);
    try {
      const result = await regenerateFeedApiKey(tournament.id);
      if (result.success) {
        setFeedApiKey(result.apiKey);
        setFeedKeyVisible(true);
      } else {
        setError(result.error);
      }
    } catch (err) {
      setError(callFailed(err));
    } finally {
      setFeedLoading(false);
    }
  }

  async function handleDisableFeedKey() {
    const confirmed = await confirm({
      title: 'Turn off the feed?',
      description: 'The feed key is removed. Any website using this feed stops getting your games straight away.',
      confirmLabel: 'Turn off feed',
    });
    if (!confirmed) return;
    setFeedLoading(true);
    setError(null);
    try {
      const result = await disableFeedApiKey(tournament.id);
      if (result.success) {
        setFeedApiKey(null);
        setFeedKeyVisible(false);
      } else {
        setError(result.error ?? 'Failed to disable feed');
      }
    } catch (err) {
      setError(callFailed(err));
    } finally {
      setFeedLoading(false);
    }
  }

  function copyToClipboard(text: string, label: 'key' | 'url' | 'snippet') {
    navigator.clipboard.writeText(text);
    setFeedCopied(label);
    setTimeout(() => setFeedCopied(null), 2000);
  }

  async function handleDeleteTournament() {
    if (deleteConfirm !== tournament.name) return;
    setDeleting(true);
    setError(null);
    try {
      const result = await deleteTournament(tournament.id);
      if (!result.success) {
        setError(result.error ?? 'Failed to delete tournament');
        return;
      }
      router.push('/tournaments');
    } catch (err) {
      setError(callFailed(err));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
    {confirmDialog}
    <Dialog open={open} onOpenChange={(next) => { if (!next && !imagesUploading) onClose(); }}>
      <DialogContent
        aria-describedby={undefined}
        // The shared close button is the last child: show that it is off while pictures upload.
        className={`block w-[calc(100%-1.5rem)] max-w-lg text-left ${imagesUploading ? '[&>button:last-child]:pointer-events-none [&>button:last-child]:opacity-30' : ''}`}
      >
        <DialogTitle className="mb-6 pr-10 leading-snug" style={{ color: 'var(--c-ink)' }}>
          Tournament Settings
        </DialogTitle>

        <div className="space-y-4">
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
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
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
              htmlFor={`${id}-rules`}
              className="block text-sm font-medium mb-1"
              style={{ color: 'var(--c-ink)' }}
            >
              House Rules{' '}
              <span style={{ color: 'var(--c-ink-3)' }}>({houseRulesText.length}/200)</span>
            </label>
            <textarea
              id={`${id}-rules`}
              value={houseRulesText}
              onChange={(e) => setHouseRulesText(e.target.value.slice(0, 200))}
              className="min-h-11 w-full px-3 py-2 text-base sm:text-sm h-20 resize-none"
              style={{
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-line)',
                color: 'var(--c-ink)',
              }}
              maxLength={200}
            />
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
            {tournament.sport === 'rugby_union' && <p className="text-xs mb-2" style={{ color: 'var(--c-ink-3)' }}>Rugby posts use fixed wording from verified game, opening and kitchen details. This custom template and house rules apply to football posts only.</p>}
            <textarea
              id={`${id}-template`}
              value={postTemplate}
              onChange={(e) => setPostTemplate(e.target.value.slice(0, 500))}
              className="min-h-11 w-full px-3 py-2 text-base sm:text-sm h-32 resize-none mono"
              style={{
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-line)',
                color: 'var(--c-ink)',
              }}
              maxLength={500}
              placeholder="Placeholders: {team_a}, {team_b}, {date}, {time}, {group_round}, {house_rules}, {booking_url}"
            />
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

          <TournamentImageUploads key={tournament.id} tournamentId={tournament.id} disabled={saving || deleting} onUploadingChange={setImagesUploading} />

          <fieldset>
            <legend
              className="block text-sm font-medium mb-2"
              style={{ color: 'var(--c-ink)' }}
            >
              Status
            </legend>
            <div className="flex gap-2">
              {(['draft', 'active', 'archived'] as const).map((s) => (
                <button
                  key={s}
                  onClick={() => handleStatusChange(s)}
                  disabled={tournament.status === s || saving || imagesUploading}
                  className="min-h-11 px-3 py-1.5 text-sm disabled:opacity-50 transition-colors"
                  style={{
                    borderRadius: 'var(--r-md)',
                    backgroundColor: tournament.status === s
                      ? 'var(--c-orange)'
                      : 'var(--c-paper-2)',
                    color: tournament.status === s
                      ? 'var(--c-card)'
                      : 'var(--c-ink-3)',
                  }}
                >
                  {s.charAt(0).toUpperCase() + s.slice(1)}
                </button>
              ))}
            </div>
          </fieldset>
        </div>

        {/* API Feed Section */}
        <div
          className="pt-4 mt-4"
          style={{ borderTop: '1px solid var(--c-line)' }}
        >
          <h3
            className="block text-sm font-medium mb-2"
            style={{ color: 'var(--c-ink)' }}
          >
            API Feed
          </h3>
          <p
            className="text-xs mb-3"
            style={{ color: 'var(--c-ink-3)' }}
          >
            Enable a public JSON feed so your brand website can display game data.
          </p>

          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <span
                className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium"
                style={{
                  backgroundColor: feedApiKey
                    ? 'var(--c-status-posted-bg)'
                    : 'var(--c-paper-2)',
                  color: feedApiKey
                    ? 'var(--c-status-posted-fg)'
                    : 'var(--c-ink-3)',
                }}
              >
                {feedApiKey ? 'Enabled' : 'Disabled'}
              </span>
            </div>

            {feedApiKey && (
              <>
                <div>
                  <label
                    htmlFor={`${id}-feed-key`}
                    className="text-xs font-medium"
                    style={{ color: 'var(--c-ink-3)' }}
                  >
                    API Key
                  </label>
                  <div className="flex items-center gap-1 mt-1">
                    <input
                      id={`${id}-feed-key`}
                      type="text"
                      readOnly
                      value={feedKeyVisible ? feedApiKey : '••••••••••••••••••••••••••••••••'}
                      className="min-h-11 min-w-0 flex-1 px-3 py-1.5 text-base sm:text-xs mono"
                      style={{
                        borderRadius: 'var(--r-md)',
                        border: '1px solid var(--c-line)',
                        backgroundColor: 'var(--c-paper)',
                        color: 'var(--c-ink-2)',
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => setFeedKeyVisible(!feedKeyVisible)}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center transition-colors"
                      style={{ color: 'var(--c-ink-3)' }}
                      aria-label={feedKeyVisible ? 'Hide feed key' : 'Show feed key'}
                      title={feedKeyVisible ? 'Hide' : 'Reveal'}
                    >
                      {feedKeyVisible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => copyToClipboard(feedApiKey, 'key')}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center transition-colors"
                      style={{ color: 'var(--c-ink-3)' }}
                      aria-label="Copy key"
                      title="Copy key"
                    >
                      {feedCopied === 'key' ? (
                        <Check className="h-3.5 w-3.5" style={{ color: 'var(--c-status-posted-fg)' }} />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor={`${id}-feed-url`}
                    className="text-xs font-medium"
                    style={{ color: 'var(--c-ink-3)' }}
                  >
                    Endpoint
                  </label>
                  <div className="flex items-center gap-1 mt-1">
                    <input
                      id={`${id}-feed-url`}
                      type="text"
                      readOnly
                      value={`${typeof window !== 'undefined' ? window.location.origin : ''}/api/feed/${tournament.id}`}
                      className="min-h-11 min-w-0 flex-1 px-3 py-1.5 text-base sm:text-xs mono"
                      style={{
                        borderRadius: 'var(--r-md)',
                        border: '1px solid var(--c-line)',
                        backgroundColor: 'var(--c-paper)',
                        color: 'var(--c-ink-2)',
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => copyToClipboard(`${window.location.origin}/api/feed/${tournament.id}`, 'url')}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center transition-colors"
                      style={{ color: 'var(--c-ink-3)' }}
                      aria-label="Copy URL"
                      title="Copy URL"
                    >
                      {feedCopied === 'url' ? (
                        <Check className="h-3.5 w-3.5" style={{ color: 'var(--c-status-posted-fg)' }} />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                <div>
                  <button
                    type="button"
                    onClick={() => {
                      const snippet = `fetch('${typeof window !== 'undefined' ? window.location.origin : ''}/api/feed/${tournament.id}', {\n  headers: { 'x-api-key': '${feedApiKey}' }\n})\n  .then(res => res.json())\n  .then(data => console.log(data.fixtures));`;
                      copyToClipboard(snippet, 'snippet');
                    }}
                    className="min-h-11 inline-flex items-center gap-1 text-xs transition-colors"
                    style={{ color: 'var(--c-ink-3)' }}
                  >
                    <Code className="h-3 w-3" />
                    {feedCopied === 'snippet' ? 'Copied!' : 'Copy code snippet'}
                  </button>
                </div>
              </>
            )}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleGenerateFeedKey}
                disabled={feedLoading || saving || imagesUploading}
                className="min-h-11 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 transition-colors"
                style={{
                  backgroundColor: 'var(--c-orange)',
                  borderRadius: 'var(--r-md)',
                }}
              >
                {feedLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                {feedApiKey ? 'Regenerate Key' : 'Enable Feed'}
              </button>
              {feedApiKey && (
                <button
                  type="button"
                  onClick={handleDisableFeedKey}
                  disabled={feedLoading || saving || imagesUploading}
                  className="min-h-11 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:opacity-50 transition-colors"
                  style={{
                    backgroundColor: 'var(--c-paper-2)',
                    color: 'var(--c-ink-3)',
                    borderRadius: 'var(--r-md)',
                  }}
                >
                  Disable Feed
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Delete Section */}
        <div
          className="pt-4 mt-4"
          style={{ borderTop: '1px solid var(--c-line)' }}
        >
          <h3
            className="block text-sm font-medium mb-2"
            style={{ color: 'var(--c-claret)' }}
          >
            Delete Tournament
          </h3>
          <p
            id={`${id}-delete-help`}
            className="text-xs mb-3"
            style={{ color: 'var(--c-ink-3)' }}
          >
            This deletes the tournament and its games. Unsent posts are cancelled and removed. Posts already published stay. Type the tournament name to confirm.
          </p>
          <input
            type="text"
            value={deleteConfirm}
            aria-label="Type the tournament name to delete it"
            aria-describedby={error ? `${id}-delete-help ${id}-error` : `${id}-delete-help`}
            onChange={(e) => setDeleteConfirm(e.target.value)}
            placeholder={tournament.name}
            className="min-h-11 w-full px-3 py-2 text-base sm:text-sm mb-2"
            style={{
              borderRadius: 'var(--r-md)',
              border: '1px solid var(--c-claret-soft)',
              color: 'var(--c-ink)',
            }}
          />
          <button
            onClick={handleDeleteTournament}
            aria-describedby={error ? `${id}-error` : undefined}
            disabled={deleteConfirm !== tournament.name || deleting || saving || imagesUploading}
            className="inline-flex min-h-11 items-center gap-2 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 transition-colors"
            style={{
              backgroundColor: 'var(--c-claret)',
              borderRadius: 'var(--r-md)',
            }}
          >
            {deleting && <Loader2 className="h-4 w-4 animate-spin" />}
            Delete Tournament
          </button>
        </div>

        {notice && (
          <p role="status" className="mt-4 text-sm" style={{ color: 'var(--c-ink-2)' }}>
            {notice}
          </p>
        )}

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
            disabled={imagesUploading}
            className="min-h-11 px-4 py-2 text-sm transition-colors"
            style={{
              color: 'var(--c-ink-3)',
              borderRadius: 'var(--r-md)',
            }}
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            aria-describedby={error ? `${id}-error` : undefined}
            disabled={saving || imagesUploading || parsePostLeadHours(postLeadHours) === null || !name.trim() || !postTemplate.trim() || platforms.length === 0}
            className="inline-flex min-h-11 items-center gap-2 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 transition-colors"
            style={{
              backgroundColor: 'var(--c-orange)',
              borderRadius: 'var(--r-md)',
            }}
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            Save Changes
          </button>
        </div>
      </DialogContent>
    </Dialog>
    </>
  );
}
