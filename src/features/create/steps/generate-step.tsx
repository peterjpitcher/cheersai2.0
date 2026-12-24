'use client';

import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { DateTime } from 'luxon';
import {
  AlertTriangle,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  FileText,
  ImagePlus,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MediaFrame, resolveMediaPlacement } from '@/components/media/media-frame';
import { MediaPicker } from '@/features/create/media/media-picker';
import { POST_NOW_SLOT_KEY } from '@/features/create/generation-context';
import { isStoryAssetSelectable } from '@/features/create/media-attachment-selector';
import { Skeleton } from '@/components/ui/skeleton';
import { PlatformBadge } from '@/components/ui/platform-badge';
import { PLATFORM_LABELS, isMetaPlatform, type CreatablePlatform } from '@/lib/platforms/registry';
import { POST_MESSAGES, hasTimePassed, metaFeedPostIssues } from '@/lib/publishing/post-rules';
import { generateContent, regenerateWithModifier } from '@/app/actions/ai-generate';
import { campaignSlotPlan, planCampaignJobs } from '@/features/create/steps/campaign-plan';
import { GENERATION_BATCH_SIZE, selectNextGenerationBatch } from '@/features/create/steps/generation-batch';
import { defaultSlotMedia } from '@/features/create/steps/slot-media';
import { SLOT_JOB_LABELS } from '@/lib/ai/slot-jobs';
import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { useToast } from '@/components/providers/toast-provider';
import type { ContentBrief } from '@/features/create/schemas/content-schemas';
import type {
  GenerationBatchContext,
  PlatformCopy,
  ScheduleSlot,
  SlotGeneratedCopy,
} from '@/types/content';
import { loadPinterestPinDefaults } from '@/app/(app)/connections/pinterest-wizard-actions';
import { PinFields } from '@/features/create/steps/pin-fields';
import { keepPinFields, toPlatformCopy } from '@/lib/ai/platform-copy';
import type { PinterestPinDefaults } from '@/lib/connections/pinterest-pin-defaults';
import { isSendPlatform } from '@/lib/platform-send/model';
import { PIN_MESSAGES, pinFieldProblem, resolvePinLink } from '@/lib/publishing/pin';
import { sendMediaProblem } from '@/lib/publishing/send-media';
import { BannerOverlay } from '@/features/planner/banner-overlay';
import { bannerConfigResolver, FIXED_BANNER_POSITION, FIXED_BANNER_BG, FIXED_BANNER_TEXT } from '@/lib/banner/config';
import type { AccountBannerDefaults, ResolvedConfig } from '@/lib/banner/config';
import { normaliseBannerText, validateBannerText, MAX_BANNER_TEXT_LENGTH } from '@/lib/banner/text';
import { buildGenerationTemporalContext } from '@/lib/create/temporal-context';
import type { MediaAssetSummary } from '@/lib/library/data';
import { composePublishBody, needsCopy } from '@/lib/publishing/compose-body';

/** Shown when a generate call throws; a returned `error` is already plain words. */
const GENERATION_FAILED = 'We could not write the copy just now. Please try again.';
const REGENERATION_FAILED = 'We could not rewrite the copy just now. Please try again.';

// ---------------------------------------------------------------------------
// Modifier chips (D-06)
// ---------------------------------------------------------------------------

const MODIFIER_CHIPS = [
  { id: 'shorter', label: 'Make shorter', modifier: 'Make the copy shorter and more concise.' },
  { id: 'formal', label: 'More formal', modifier: 'Increase formality while keeping warmth.' },
  { id: 'emoji', label: 'Add emoji', modifier: 'Add relevant emojis to enhance the message.' },
  { id: 'cta', label: 'Stronger CTA', modifier: 'Strengthen the call-to-action with more urgency.' },
  { id: 'casual', label: 'More casual', modifier: 'Make the tone more relaxed and conversational.' },
  { id: 'longer', label: 'More detail', modifier: 'Add more specific details and description.' },
] as const;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Run async tasks with bounded concurrency (replaces p-limit for webpack compat) */
function limitConcurrency<T>(tasks: (() => Promise<T>)[], concurrency: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < tasks.length) {
      const idx = next++;
      results[idx] = await tasks[idx]();
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker());
  return Promise.allSettled(workers).then(() => results);
}

/** Convert a ScheduleSlot to an ISO timestamp in Europe/London */
function slotToIso(slot: ScheduleSlot): string {
  return DateTime.fromISO(`${slot.date}T${slot.time}`, { zone: DEFAULT_TIMEZONE }).toISO()!;
}

function createEmptyStoryCopy(): PlatformCopy {
  return {
    facebook: { body: '' },
    instagram: { body: '' },
  };
}

function storyCopySignature(copies: SlotGeneratedCopy[]): string {
  return JSON.stringify(
    copies.map((copy) => ({
      slotKey: copy.slotKey,
      scheduledAt: copy.scheduledAt,
      label: copy.label ?? null,
      status: copy.status,
      approved: copy.approved === true,
      mediaIds: copy.mediaIds ?? null,
      bannerTextOverride: copy.bannerTextOverride ?? null,
      facebookBody: copy.copy?.facebook.body ?? null,
      instagramBody: copy.copy?.instagram.body ?? null,
      linkedinBody: copy.copy?.linkedin?.body ?? null,
    })),
  );
}

/** Format a slot for display in card headers */
function formatSlotHeader(slot: ScheduleSlot): string {
  const dt = DateTime.fromISO(`${slot.date}T${slot.time}`, { zone: DEFAULT_TIMEZONE });
  return dt.toFormat('EEE d MMM, HH:mm');
}

/** Resolve a slot's attached media ids against the loaded library. */
function resolveSlotAssets(mediaIds: string[], libraryItems?: MediaAssetSummary[]): MediaAssetSummary[] {
  return mediaIds
    .map((id) => libraryItems?.find((item) => item.id === id))
    .filter((item): item is MediaAssetSummary => Boolean(item));
}

// ---------------------------------------------------------------------------
// Story readiness
// ---------------------------------------------------------------------------

type StoryReadiness = { ready: true } | { ready: false; message: string };

const STORY_READY: StoryReadiness = { ready: true };

/**
 * Mirror of the contract the server enforces when saving a story: exactly one
 * attachment, an image, with a 1080x1920 derivative. Evaluated per slot so the
 * card can name the actual problem instead of claiming ready and failing on the
 * final click. The per-asset half reuses isStoryAssetSelectable, the same
 * predicate the media picker gates selection on.
 */
function evaluateStoryReadiness(mediaIds: string[], assets: MediaAssetSummary[]): StoryReadiness {
  if (mediaIds.length === 0) {
    return { ready: false, message: 'Add an image before scheduling this story.' };
  }
  if (mediaIds.length > 1) {
    return { ready: false, message: 'A story publishes a single image. Remove the extra media.' };
  }

  const [asset] = assets;
  if (!asset) {
    return { ready: false, message: 'This image is not available. Pick another image.' };
  }
  if (asset.mediaType !== 'image') {
    return { ready: false, message: 'Stories need an image. Swap the video for a photo.' };
  }
  if (asset.processedStatus !== 'ready') {
    return { ready: false, message: 'This image is still processing. Try again in a moment.' };
  }
  if (!isStoryAssetSelectable(asset)) {
    return { ready: false, message: 'This image has no 9:16 story crop. Pick another image.' };
  }

  return STORY_READY;
}

// ---------------------------------------------------------------------------
// Per-slot overlay input
// ---------------------------------------------------------------------------

interface SlotOverlayInputProps {
  slotKey: string;
  value: string;
  /** Label the worker would print with no typed override (events only). */
  autoLabel: string | null;
  invalid: boolean;
  disabled: boolean;
  onChange: (slotKey: string, value: string) => void;
}

/**
 * Optional free-text overlay for one slot. Extracted so feed and story cards
 * share one control: the two placements follow the same overlay rule, and the
 * story card previews the same text over its 9:16 crop.
 */
function SlotOverlayInput({
  slotKey,
  value,
  autoLabel,
  invalid,
  disabled,
  onChange,
}: SlotOverlayInputProps): React.JSX.Element {
  return (
    <div className="mx-auto w-full max-w-6xl space-y-1.5">
      <label
        htmlFor={`overlay-${slotKey}`}
        className="text-xs font-medium text-muted-foreground"
      >
        Image overlay (optional)
      </label>
      <input
        id={`overlay-${slotKey}`}
        type="text"
        maxLength={MAX_BANNER_TEXT_LENGTH}
        value={value}
        onChange={(e) => onChange(slotKey, e.target.value)}
        disabled={disabled}
        placeholder={
          autoLabel
            ? `Auto: ${autoLabel}, type to override`
            : 'Add overlay text, e.g. £5 PINTS, leave blank for none'
        }
        aria-invalid={invalid}
        aria-describedby={`overlay-help-${slotKey}`}
        className="flex w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-[0_1px_2px_0_rgb(0_0_0/0.04)] placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:bg-muted/40 disabled:text-muted-foreground"
      />
      {invalid ? (
        <p id={`overlay-help-${slotKey}`} className="text-xs text-destructive">
          Overlay text can only use letters, numbers, spaces, £ and basic punctuation.
        </p>
      ) : (
        <p id={`overlay-help-${slotKey}`} className="text-xs text-muted-foreground">
          Shows as a strip on the image. Leave blank for no overlay.
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface GenerateStepProps {
  contentId: string | null;
  contentBrief: ContentBrief;
  selectedSlots: ScheduleSlot[];
  generatedSlotCopies: SlotGeneratedCopy[];
  onSlotCopiesChange: (copies: SlotGeneratedCopy[]) => void;
  selectedMediaIds: string[];
  publishMode: 'now' | 'schedule';
  isContextStale: boolean;
  onGeneratedWithContext: (ctx: GenerationBatchContext) => void;
  onSaveDraft: () => Promise<void>;
  onScheduleAll: () => Promise<void>;
  onQueueAll: () => Promise<void>;
  isSubmitting: boolean;
  accountId: string;
  libraryItems?: MediaAssetSummary[];
  /** Propagates library changes (e.g. uploads in the per-slot media modal) up to the wizard. */
  onLibraryUpdate?: Dispatch<SetStateAction<MediaAssetSummary[]>>;
  bannerDefaults?: AccountBannerDefaults | null;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Step 3: AI content generation (final step).
 *
 * Multi-card batch generation — one card per schedule slot. Each card shows
 * platform-specific copy that can be edited inline. Modifier chips allow
 * refinement per slot. Final action buttons schedule/queue all ready cards.
 */
export function GenerateStep({
  contentId,
  contentBrief,
  selectedSlots,
  generatedSlotCopies,
  onSlotCopiesChange,
  selectedMediaIds,
  publishMode,
  isContextStale,
  onGeneratedWithContext,
  onSaveDraft,
  onScheduleAll,
  onQueueAll,
  isSubmitting,
  accountId,
  libraryItems,
  onLibraryUpdate,
  bannerDefaults,
}: GenerateStepProps): React.JSX.Element {
  const platforms = (contentBrief.platforms ?? []) as CreatablePlatform[];
  const contentPlacement =
    "placement" in contentBrief && typeof contentBrief.placement === "string"
      ? contentBrief.placement
      : "placements" in contentBrief &&
          Array.isArray(contentBrief.placements) &&
          contentBrief.placements.includes("story") &&
          !contentBrief.placements.includes("feed")
        ? "story"
      : null;
  const isStorySchedule = contentBrief.contentType === 'story' || contentPlacement === 'story';
  // A brief carrying both placements resolves contentPlacement to null and takes
  // the feed branch, so without this the user would approve a story overlay they
  // never saw at 9:16.
  const hasStoryPlacement =
    contentPlacement === 'story' ||
    ('placements' in contentBrief &&
      Array.isArray(contentBrief.placements) &&
      contentBrief.placements.includes('story'));
  const isMixedPlacement = hasStoryPlacement && !isStorySchedule;
  const previewPlacement = resolveMediaPlacement({
    placement: contentPlacement,
    contentType: contentBrief.contentType,
  });
  const [isSavingDraft, setIsSavingDraft] = useState(false);
  const [isScheduling, setIsScheduling] = useState(false);
  const [isQueueing, setIsQueueing] = useState(false);
  const [isGeneratingBatch, setIsGeneratingBatch] = useState(false);
  const [expandedCards, setExpandedCards] = useState<Set<string>>(new Set());
  // slotKey of the card whose media is being swapped (null = no modal open)
  const [mediaTargetSlot, setMediaTargetSlot] = useState<string | null>(null);
  const toast = useToast();

  const bannerConfig = useMemo(() => {
    if (!bannerDefaults) return null;
    return bannerConfigResolver(bannerDefaults, {
      banner_enabled: null,
      banner_text_override: null,
      banner_position: null,
      banner_bg: null,
      banner_text_colour: null,
    });
  }, [bannerDefaults]);

  /** Auto-resize textarea to fit content */
  const autoResize = useCallback((el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, []);

  // Resolve effective slots: for "Post Now" with no slots, create a virtual one.
  // Otherwise sort chronologically so cards read in date order (ISO strings sort
  // lexicographically = chronologically).
  const effectiveSlots: ScheduleSlot[] = useMemo(() =>
    publishMode === 'now' && selectedSlots.length === 0
      ? [{
          key: POST_NOW_SLOT_KEY,
          date: DateTime.now().setZone(DEFAULT_TIMEZONE).toFormat('yyyy-MM-dd'),
          time: DateTime.now().setZone(DEFAULT_TIMEZONE).toFormat('HH:mm'),
          source: 'manual' as const,
        }]
      : [...selectedSlots].sort((a, b) => slotToIso(a).localeCompare(slotToIso(b))),
  [publishMode, selectedSlots]);

  // Event campaigns: each slot's job, in send order (B3). Their slots are then
  // written one at a time so each post knows how the others opened. Null for
  // every other kind of post, which is still written three at a time.
  const slotJobs = useMemo(
    () => (isStorySchedule ? null : planCampaignJobs(contentBrief, effectiveSlots.map((slot) => slotToIso(slot)))),
    [contentBrief, effectiveSlots, isStorySchedule],
  );

  // Event campaigns: a default picture for each slot from its job (B6, slot-media.ts). The
  // announcement and the day keep the campaign's artwork (undefined); the posts in between
  // take photos the owner tagged "reuse". Applied only to slots with no picture of their own.
  const slotMediaDefaults = useMemo(
    () => (slotJobs
      ? defaultSlotMedia(slotJobs, libraryItems ?? [], {
          host: contentBrief.contentType === 'event' ? contentBrief.facts?.host ?? null : null,
        })
      : null),
    [contentBrief, libraryItems, slotJobs],
  );

  useEffect(() => {
    if (!isStorySchedule) return;

    const nextCopies: SlotGeneratedCopy[] = effectiveSlots.map((slot) => {
      const existing = generatedSlotCopies.find((copy) => copy.slotKey === slot.key);
      return {
        slotKey: slot.key,
        scheduledAt: publishMode === 'now' && slot.key === POST_NOW_SLOT_KEY ? null : slotToIso(slot),
        label: slot.label,
        copy: createEmptyStoryCopy(),
        warnings: [],
        status: 'ready',
        approved: true,
        mediaIds: existing?.mediaIds,
        // Carry typed overlay text through the rebuild. Without this, any change
        // that shifts the signature (a retimed slot, replaced media) silently
        // discards text the user has already typed.
        bannerTextOverride: existing?.bannerTextOverride,
      };
    });

    if (storyCopySignature(generatedSlotCopies) === storyCopySignature(nextCopies)) {
      return;
    }

    onSlotCopiesChange(nextCopies);
    setExpandedCards(new Set(effectiveSlots.map((slot) => slot.key)));
    onGeneratedWithContext({
      mediaIds: selectedMediaIds,
      slots: effectiveSlots.map((slot) => ({
        key: slot.key,
        date: slot.date,
        time: slot.time,
        label: slot.label,
      })),
    });
  }, [
    effectiveSlots,
    generatedSlotCopies,
    isStorySchedule,
    onGeneratedWithContext,
    onSlotCopiesChange,
    publishMode,
    selectedMediaIds,
  ]);

  // Per-slot story readiness, keyed by slotKey. Computed for every slot so the
  // card and the final action button read the same verdict, and so a brief that
  // is not story-only still costs nothing to evaluate.
  const storyReadinessBySlot = useMemo(() => {
    const byKey = new Map<string, StoryReadiness>();
    for (const slot of effectiveSlots) {
      const mediaIds = generatedSlotCopies.find((sc) => sc.slotKey === slot.key)?.mediaIds ?? selectedMediaIds;
      byKey.set(slot.key, evaluateStoryReadiness(mediaIds, resolveSlotAssets(mediaIds, libraryItems)));
    }
    return byKey;
  }, [effectiveSlots, generatedSlotCopies, libraryItems, selectedMediaIds]);

  // Stop the user at the button rather than after the final click: the server
  // hard-rejects any story slot that misses the media contract.
  const blockStoryScheduling =
    isStorySchedule && Array.from(storyReadinessBySlot.values()).some((readiness) => !readiness.ready);

  const isBusy = isSubmitting || isSavingDraft || isScheduling || isQueueing || isGeneratingBatch;

  // The boards, default board and website a pin's fields start from.
  const [pinDefaults, setPinDefaults] = useState<PinterestPinDefaults | null>(null);
  const wantsPins = !isStorySchedule && platforms.includes('pinterest');
  useEffect(() => {
    if (!wantsPins) return;
    let cancelled = false;
    loadPinterestPinDefaults()
      .then((defaults) => {
        if (!cancelled) setPinDefaults(defaults);
      })
      // The server fills the default board and link itself, and says if it cannot.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [wantsPins]);

  // LinkedIn's and Pinterest's own rules, on the approved posts. The server checks them again.
  const sendProblems: string[] = [];
  if (!isStorySchedule) {
    for (const sc of generatedSlotCopies) {
      if (!sc.approved || sc.status !== 'ready' || !sc.copy) continue;
      const types = (sc.mediaIds ?? selectedMediaIds).map(
        (id) => libraryItems?.find((item) => item.id === id)?.mediaType ?? 'image',
      );
      for (const platform of platforms.filter(isSendPlatform)) {
        const problem = sendMediaProblem(platform, types);
        if (problem) sendProblems.push(problem);
      }
      const pin = sc.copy.pinterest;
      if (platforms.includes('pinterest') && pin) {
        // Defaults not loaded: an untouched link or board is left to the server.
        const link = pin.link ?? (pinDefaults ? resolvePinLink(undefined, contentBrief.ctaLinks?.facebook, pinDefaults.websiteUrl) : undefined);
        const problem = pinFieldProblem({ title: pin.title ?? '', link: link ?? 'https://pending.invalid', altText: pin.altText ?? '' });
        if (problem) sendProblems.push(problem);
        if (pinDefaults && !pin.boardId && !pinDefaults.defaultBoardId) sendProblems.push(PIN_MESSAGES.boardMissing);
      }
    }
  }
  const sendBlockers = [...new Set(sendProblems)];

  // What would stop a Facebook or Instagram post being sent, shown on its card
  // before approval. The server checks the same rules again.
  const cardProblems = new Map<string, string[]>();
  for (const slot of effectiveSlots) {
    const sc = generatedSlotCopies.find((copy) => copy.slotKey === slot.key);
    if (!sc || sc.status !== 'ready' || !sc.copy) continue;
    const problems: string[] = [];
    if (!isStorySchedule) {
      const types = (sc.mediaIds ?? selectedMediaIds).map(
        (id) => libraryItems?.find((item) => item.id === id)?.mediaType ?? 'image',
      );
      for (const platform of platforms.filter(isMetaPlatform)) {
        const copy = sc.copy[platform];
        if (!copy) continue;
        const body = composePublishBody(platform, copy, {
          ctaLinks: contentBrief.ctaLinks,
          contentType: contentBrief.contentType,
          ctaLabel: contentBrief.contentType === 'weekly_recurring' ? contentBrief.ctaLabel : undefined,
        });
        problems.push(...metaFeedPostIssues(platform, types, body).map((issue) => issue.message));
      }
    }
    if (publishMode === 'schedule' && hasTimePassed(slotToIso(slot))) problems.push(POST_MESSAGES.timePassed);
    if (problems.length) cardProblems.set(slot.key, [...new Set(problems)]);
  }
  const hasBlockedCard = generatedSlotCopies.some(
    (sc) => sc.approved && sc.status === 'ready' && cardProblems.has(sc.slotKey),
  );

  // Count ready / approved vs total
  const readyCount = generatedSlotCopies.filter(sc => sc.status === 'ready').length;
  const approvedCount = generatedSlotCopies.filter(sc => sc.approved && sc.status === 'ready' && sc.copy).length;
  const totalCount = effectiveSlots.length;
  // A platform ticked after the copy was written (or a LinkedIn caption emptied)
  // leaves an approved post with nothing to say there: block the final button.
  const platformsWithoutCopy = isStorySchedule
    ? []
    : platforms.filter((platform) =>
        generatedSlotCopies.some(
          (sc) =>
            sc.approved &&
            sc.status === 'ready' &&
            sc.copy &&
            // Only copy generated with LinkedIn leaves Facebook or Instagram blank
            // on purpose; without it they behave as they always have.
            (isSendPlatform(platform) || sc.copy.linkedin !== undefined || sc.copy.pinterest !== undefined) &&
            needsCopy(platform, sc.copy[platform]),
        ),
      );
  const hasAnyGenerated = generatedSlotCopies.length > 0;
  const ungeneratedCount = effectiveSlots.filter(
    (s) => generatedSlotCopies.find((c) => c.slotKey === s.key)?.status !== 'ready',
  ).length;

  // -----------------------------------------------------------------------
  // Toggle card expand/collapse
  // -----------------------------------------------------------------------

  const toggleCard = useCallback((key: string) => {
    setExpandedCards(prev => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  // -----------------------------------------------------------------------
  // Batch generation: generate all slots with bounded concurrency
  // -----------------------------------------------------------------------

  const runGeneration = useCallback(async (scope: 'all' | 'next') => {
    if (!contentId) return;
    if (isStorySchedule) return;
    // Double-submit guard (F7): bail if a batch is already running so a rapid
    // second click can't fire the generation server action twice.
    if (isGeneratingBatch) return;

    // Work from a slotKey-keyed map so we can generate a subset (one batch) while
    // preserving copy already produced for other slots. Preserve any existing
    // *explicit* per-slot media choice; leave mediaIds undefined otherwise so the
    // slot inherits the live wizard-level selection at submit time (an empty array
    // would freeze "no media" and defeat the `?? selectedMediaIds` fallback).
    const byKey = new Map<string, SlotGeneratedCopy>(
      generatedSlotCopies.map((c) => [c.slotKey, c] as const),
    );
    effectiveSlots.forEach((slot, index) => {
      const existing = byKey.get(slot.key);
      // A default picture only where the slot has none of its own: undefined, never an
      // explicit choice (an empty array included).
      const defaultMedia = slotMediaDefaults?.[index];
      if (!existing) {
        byKey.set(slot.key, {
          slotKey: slot.key,
          scheduledAt: publishMode === 'now' && slot.key === POST_NOW_SLOT_KEY ? null : slotToIso(slot),
          label: slot.label,
          copy: null,
          warnings: [],
          status: 'pending',
          ...(defaultMedia ? { mediaIds: defaultMedia } : {}),
        });
      } else if (existing.mediaIds === undefined && defaultMedia) {
        byKey.set(slot.key, { ...existing, mediaIds: defaultMedia });
      }
    });

    // 'all' (Regenerate All) resets and regenerates every slot; 'next' generates
    // the next page of not-yet-ready slots, up to GENERATION_BATCH_SIZE.
    let targets: ScheduleSlot[];
    if (scope === 'all') {
      for (const slot of effectiveSlots) {
        const prev = byKey.get(slot.key)!;
        byKey.set(slot.key, { ...prev, copy: null, warnings: [], status: 'pending', error: undefined, approved: false, job: undefined });
      }
      targets = effectiveSlots;
    } else {
      const readyKeys = new Set(
        effectiveSlots.filter((s) => byKey.get(s.key)?.status === 'ready').map((s) => s.key),
      );
      const targetKeys = new Set(
        selectNextGenerationBatch(effectiveSlots.map((s) => s.key), readyKeys, GENERATION_BATCH_SIZE),
      );
      targets = effectiveSlots.filter((s) => targetKeys.has(s.key));
    }

    if (!targets.length) return;

    setIsGeneratingBatch(true);
    const emit = () => onSlotCopiesChange(effectiveSlots.map((s) => byKey.get(s.key)!));
    // Expand the cards being generated so the user can watch progress.
    setExpandedCards((prev) => {
      const next = new Set(prev);
      for (const slot of targets) next.add(slot.key);
      return next;
    });
    emit();

    const tasks = targets.map((slot) =>
      async () => {
        // Read before anything clears it, so the owner's pin choices survive.
        const previousCopy = generatedSlotCopies.find((sc) => sc.slotKey === slot.key)?.copy;
        byKey.set(slot.key, { ...byKey.get(slot.key)!, status: 'generating' });
        emit();

        try {
          const slotIso = publishMode === 'now' && slot.key === POST_NOW_SLOT_KEY
            ? null
            : slotToIso(slot);
          // Built when this slot's turn comes, so it sees the copy of every
          // slot written before it in this run.
          const campaign = slotJobs
            ? campaignSlotPlan(
                contentBrief,
                slotJobs,
                effectiveSlots.findIndex((s) => s.key === slot.key),
                effectiveSlots.map((s) => (s.key === slot.key ? undefined : byKey.get(s.key))),
              )
            : undefined;
          // Timing facts are derived server-side from the brief plus slotIso so
          // the browser clock never decides what "now" means.
          // Written from the slot's own pictures when it has them, so the words match what shows.
          const result = await generateContent(contentId, contentBrief, {
            mediaIds: byKey.get(slot.key)!.mediaIds ?? selectedMediaIds,
            scheduledAt: slotIso,
            slotLabel: slot.label,
            campaign,
          });

          const prev = byKey.get(slot.key)!;
          if (result.error) {
            byKey.set(slot.key, { ...prev, status: 'failed', error: result.error });
          } else if (result.data) {
            byKey.set(slot.key, {
              ...prev,
              status: 'ready',
              copy: keepPinFields(previousCopy, toPlatformCopy(result.data.copy)),
              warnings: result.data.warnings,
              error: undefined,
              job: campaign?.job,
            });
          }
        } catch {
          // A thrown server action reaches the browser as technical text: never show it.
          const prev = byKey.get(slot.key)!;
          byKey.set(slot.key, {
            ...prev,
            status: 'failed',
            error: GENERATION_FAILED,
          });
        }

        emit();
      },
    );

    // An event campaign's slots are written one at a time, in send order (B3).
    await limitConcurrency(tasks, slotJobs ? 1 : 3);

    // Surface batch generation failures (F8): allSettled swallows per-slot
    // errors, so summarise any failed slots via toast without throwing.
    const failedCount = targets.filter((s) => byKey.get(s.key)?.status === 'failed').length;
    if (failedCount > 0) {
      toast.error(`${failedCount} of ${targets.length} post${targets.length === 1 ? '' : 's'} couldn't be generated`);
    }

    // Record generation context
    onGeneratedWithContext({
      mediaIds: selectedMediaIds,
      slots: effectiveSlots.map(s => ({
        key: s.key,
        date: s.date,
        time: s.time,
        label: s.label,
      })),
    });

    setIsGeneratingBatch(false);
  }, [contentId, contentBrief, effectiveSlots, slotJobs, slotMediaDefaults, selectedMediaIds, publishMode, onSlotCopiesChange, onGeneratedWithContext, generatedSlotCopies, isStorySchedule, isGeneratingBatch, toast]);

  const handleGenerateAll = useCallback(() => runGeneration('all'), [runGeneration]);
  const handleGenerateNext = useCallback(() => runGeneration('next'), [runGeneration]);

  // -----------------------------------------------------------------------
  // Single-slot regeneration
  // -----------------------------------------------------------------------

  const handleRegenerateSlot = useCallback(async (slotKey: string, modifier?: string) => {
    if (!contentId) return;
    if (isStorySchedule) return;

    const index = effectiveSlots.findIndex(s => s.key === slotKey);
    const slot = effectiveSlots[index];
    if (!slot) return;

    // Mark slot as generating
    const updated = generatedSlotCopies.map(sc =>
      sc.slotKey === slotKey ? { ...sc, status: 'generating' as const, error: undefined } : sc,
    );
    onSlotCopiesChange(updated);

    try {
      const slotIso = publishMode === 'now' && slot.key === POST_NOW_SLOT_KEY
        ? null
        : slotToIso(slot);
      // A post rewritten on its own is told how every other post in its
      // campaign opened, the later ones as well as the earlier (B3).
      const campaign = slotJobs
        ? campaignSlotPlan(
            contentBrief,
            slotJobs,
            index,
            effectiveSlots.map((s) => (s.key === slotKey ? undefined : generatedSlotCopies.find((sc) => sc.slotKey === s.key))),
          )
        : undefined;
      // See the batch path above: the server owns every temporal fact.
      const slotMedia = generatedSlotCopies.find((sc) => sc.slotKey === slotKey)?.mediaIds;
      const context = { mediaIds: slotMedia ?? selectedMediaIds, scheduledAt: slotIso, slotLabel: slot.label, campaign };
      const result = modifier
        ? await regenerateWithModifier(contentId, contentBrief, modifier, context)
        : await generateContent(contentId, contentBrief, context);

      const previousCopy = generatedSlotCopies.find((sc) => sc.slotKey === slotKey)?.copy;
      const finalCopies = generatedSlotCopies.map(sc => {
        if (sc.slotKey !== slotKey) return sc;
        if (result.error) {
          return { ...sc, status: 'failed' as const, error: result.error };
        }
        if (result.data) {
          return {
            ...sc,
            status: 'ready' as const,
            copy: keepPinFields(previousCopy, toPlatformCopy(result.data.copy)),
            warnings: result.data.warnings,
            error: undefined,
            job: campaign?.job,
          };
        }
        return sc;
      });
      onSlotCopiesChange(finalCopies);

      if (result.data && modifier) {
        toast.success('Content regenerated');
      }
    } catch {
      // A thrown server action reaches the browser as technical text: never show it.
      const errorMsg = modifier ? REGENERATION_FAILED : GENERATION_FAILED;
      const failCopies = generatedSlotCopies.map(sc =>
        sc.slotKey === slotKey ? { ...sc, status: 'failed' as const, error: errorMsg } : sc,
      );
      onSlotCopiesChange(failCopies);
      toast.error(errorMsg);
    }
  }, [contentId, contentBrief, effectiveSlots, slotJobs, generatedSlotCopies, selectedMediaIds, publishMode, onSlotCopiesChange, toast, isStorySchedule]);

  // -----------------------------------------------------------------------
  // Inline editing: update platform copy in a specific slot
  // -----------------------------------------------------------------------

  const handleEditCopy = useCallback(
    (slotKey: string, platform: CreatablePlatform, field: string, value: string) => {
      const updated = generatedSlotCopies.map(sc => {
        if (sc.slotKey !== slotKey || !sc.copy) return sc;
        return {
          ...sc,
          copy: {
            ...sc.copy,
            [platform]: { ...sc.copy[platform], [field]: value },
          },
        };
      });
      onSlotCopiesChange(updated);
    },
    [generatedSlotCopies, onSlotCopiesChange],
  );

  // -----------------------------------------------------------------------
  // Per-card approval: lock a reviewed card and include it in scheduling
  // -----------------------------------------------------------------------

  const handleToggleApprove = useCallback(
    (slotKey: string, approved: boolean) => {
      const updated = generatedSlotCopies.map(sc =>
        sc.slotKey === slotKey ? { ...sc, approved } : sc,
      );
      onSlotCopiesChange(updated);
    },
    [generatedSlotCopies, onSlotCopiesChange],
  );

  // -----------------------------------------------------------------------
  // Per-card media: swap the media attached to a single slot
  // -----------------------------------------------------------------------

  const handleSlotMediaChange = useCallback(
    (slotKey: string, mediaIds: string[]) => {
      const updated = generatedSlotCopies.map(sc =>
        sc.slotKey === slotKey ? { ...sc, mediaIds } : sc,
      );
      onSlotCopiesChange(updated);
    },
    [generatedSlotCopies, onSlotCopiesChange],
  );

  // -----------------------------------------------------------------------
  // Per-card overlay: set the optional free-text banner label for a slot.
  // Blank = no overlay (opt-in). Stored verbatim here; normalised/validated at
  // persist time (createScheduledBatch) and previewed live below.
  // -----------------------------------------------------------------------

  const handleSlotBannerChange = useCallback(
    (slotKey: string, bannerTextOverride: string) => {
      const updated = generatedSlotCopies.map(sc =>
        sc.slotKey === slotKey ? { ...sc, bannerTextOverride } : sc,
      );
      onSlotCopiesChange(updated);
    },
    [generatedSlotCopies, onSlotCopiesChange],
  );

  // -----------------------------------------------------------------------
  // Render: Save Draft button (reusable)
  // -----------------------------------------------------------------------

  const renderSaveDraftButton = (size?: 'sm' | 'default') => (
    <Button
      type="button"
      variant="outline"
      size={size}
      onClick={async () => {
        setIsSavingDraft(true);
        try { await onSaveDraft(); } finally { setIsSavingDraft(false); }
      }}
      disabled={!contentId || isBusy}
    >
      {isSavingDraft ? (
        <Loader2 className="size-4 mr-1.5 animate-spin" aria-hidden="true" />
      ) : (
        <FileText className="size-4 mr-1.5" aria-hidden="true" />
      )}
      Save as Draft
    </Button>
  );

  // -----------------------------------------------------------------------
  // Render: Placeholder state (nothing generated yet)
  // -----------------------------------------------------------------------

  if (isStorySchedule && !hasAnyGenerated) {
    return (
      <div className="flex flex-col items-center justify-center gap-4 py-12 text-center">
        <div className="rounded-full bg-primary/10 p-4">
          <CalendarClock className="size-8 text-primary" aria-hidden="true" />
        </div>
        <div className="space-y-1">
          <h3 className="text-lg font-semibold text-foreground">Preparing story schedule</h3>
        </div>
        <div className="flex gap-2 mt-4">
          {renderSaveDraftButton('sm')}
        </div>
      </div>
    );
  }

  if (!hasAnyGenerated && !isGeneratingBatch) {
    return (
      <div className="flex flex-col items-center justify-center gap-4 py-12 text-center">
        <div className="rounded-full bg-primary/10 p-4">
          <Sparkles className="size-8 text-primary" aria-hidden="true" />
        </div>
        <div className="space-y-1">
          <h3 className="text-lg font-semibold text-foreground">Ready to generate</h3>
          <p className="text-sm text-muted-foreground max-w-md">
            {totalCount === 1
              ? `Click Generate to create AI-powered content for ${platforms.map((p) => PLATFORM_LABELS[p]).join(', ')}.`
              : `Click Generate All to create content for ${totalCount} schedule slot${totalCount === 1 ? '' : 's'} across ${platforms.map((p) => PLATFORM_LABELS[p]).join(', ')}.`
            }
          </p>
        </div>
        <Button type="button" onClick={handleGenerateNext} disabled={!contentId}>
          <Sparkles className="size-4 mr-1.5" aria-hidden="true" />
          {totalCount <= 1
            ? 'Generate Content'
            : totalCount > GENERATION_BATCH_SIZE
              ? `Generate first ${GENERATION_BATCH_SIZE} of ${totalCount}`
              : `Generate All (${totalCount})`}
        </Button>
        {!contentId && (
          <p className="text-xs text-muted-foreground">Save your brief first to enable generation.</p>
        )}
        <div className="flex gap-2 mt-4">
          {renderSaveDraftButton('sm')}
        </div>
      </div>
    );
  }

  // -----------------------------------------------------------------------
  // Render: Multi-card generated state
  // -----------------------------------------------------------------------

  return (
    <div className="space-y-4">
      {/* Header with progress */}
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-semibold text-foreground">
          {isStorySchedule ? 'Story Schedule' : 'Generated Content'}
        </h3>
        <span className="text-sm text-muted-foreground">
          {readyCount} of {totalCount} {isStorySchedule ? 'story slot' : 'post'}{totalCount === 1 ? '' : 's'} ready
        </span>
      </div>

      {/* Stale-context warning */}
      {isContextStale && !isStorySchedule && (
        <div
          className="flex items-start gap-2 rounded-lg p-3 text-sm"
          style={{ background: 'var(--c-orange-soft)', border: '1px solid var(--c-orange)', borderRadius: 'var(--r-lg)', color: 'var(--c-ink)' }}
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-medium">Your media or schedule has changed since generation</p>
            <p className="text-xs" style={{ color: 'var(--c-ink-2)' }}>
              Regenerate to update. Schedule and Queue are disabled until you regenerate.
            </p>
          </div>
        </div>
      )}

      {/* A draft reopened here may still carry a platform that has no stories. */}
      {isStorySchedule && platforms.some(isSendPlatform) && (
        <p className="text-sm text-muted-foreground">
          {platforms.filter(isSendPlatform).map((platform) => PLATFORM_LABELS[platform]).join(' and ')}
          {platforms.filter(isSendPlatform).length > 1 ? ' are' : ' is'} not available for stories.
        </p>
      )}

      {platformsWithoutCopy.length > 0 && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg p-3 text-sm"
          style={{ background: 'var(--c-orange-soft)', border: '1px solid var(--c-orange)', borderRadius: 'var(--r-lg)', color: 'var(--c-ink)' }}
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <p>
            No {platformsWithoutCopy.map((platform) => PLATFORM_LABELS[platform]).join(' or ')} copy yet for at least one
            approved post. Press Regenerate All to write it.
          </p>
        </div>
      )}

      {sendBlockers.length > 0 && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg p-3 text-sm"
          style={{ background: 'var(--c-orange-soft)', border: '1px solid var(--c-orange)', borderRadius: 'var(--r-lg)', color: 'var(--c-ink)' }}
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <ul>
            {sendBlockers.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Regenerate All button */}
      {hasAnyGenerated && !isStorySchedule && (
        <div className="flex justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleGenerateAll}
            disabled={!contentId || isGeneratingBatch}
          >
            {isGeneratingBatch ? (
              <Loader2 className="size-3.5 mr-1.5 animate-spin" aria-hidden="true" />
            ) : (
              <RotateCcw className="size-3.5 mr-1.5" aria-hidden="true" />
            )}
            Regenerate All
          </Button>
        </div>
      )}

      {/* Generate next batch — long weekly runs generate a page at a time */}
      {hasAnyGenerated && !isStorySchedule && ungeneratedCount > 0 && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3">
          <p className="text-sm text-muted-foreground">
            {ungeneratedCount} of {totalCount} posts not generated yet.
          </p>
          <Button
            type="button"
            size="sm"
            onClick={handleGenerateNext}
            disabled={!contentId || isGeneratingBatch}
          >
            {isGeneratingBatch ? (
              <Loader2 className="size-3.5 mr-1.5 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="size-3.5 mr-1.5" aria-hidden="true" />
            )}
            Generate next {Math.min(GENERATION_BATCH_SIZE, ungeneratedCount)}
          </Button>
        </div>
      )}

      {/* Slot cards */}
      <div className="space-y-3">
        {effectiveSlots.map((slot) => {
          const slotCopy = generatedSlotCopies.find(sc => sc.slotKey === slot.key);
          const isExpanded = expandedCards.has(slot.key);
          const status = slotCopy?.status ?? 'pending';
          const isApproved = slotCopy?.approved === true;
          // The job an event post was written for (B3). A draft saved with a
          // job this build no longer knows shows none.
          const jobLabel = slotCopy?.job ? SLOT_JOB_LABELS[slotCopy.job] : undefined;
          // Overlays: events show a dynamic auto date-label (matching what the
          // publish worker prints) when no override is typed; other content types
          // stay opt-in (blank = no overlay). The auto-label is display-only: the
          // input stays empty so the saved override remains null and the worker
          // recomputes the label per post date. Placement is not consulted, so an
          // event story gets the same automatic label as an event feed post.
          const typedOverlay = normaliseBannerText(slotCopy?.bannerTextOverride);
          const autoOverlayLabel =
            !typedOverlay && contentBrief.contentType === 'event' && slot.key !== 'now'
              ? (() => {
                  try {
                    return (
                      buildGenerationTemporalContext({
                        contentType: contentBrief.contentType,
                        brief: contentBrief as Record<string, unknown>,
                        scheduledAt: slotToIso(slot),
                      }).proximityLabel ?? null
                    );
                  } catch {
                    return null;
                  }
                })()
              : null;
          const slotOverlayText = typedOverlay ?? autoOverlayLabel;
          const slotOverlayInvalid = !validateBannerText(slotCopy?.bannerTextOverride).ok;
          const slotBannerConfig: ResolvedConfig | null = slotOverlayText
            ? bannerConfig
              ? { ...bannerConfig, enabled: true, textOverride: slotOverlayText }
              : {
                  enabled: true,
                  position: FIXED_BANNER_POSITION,
                  bgColour: FIXED_BANNER_BG,
                  textColour: FIXED_BANNER_TEXT,
                  textOverride: slotOverlayText,
                }
            : null;
          const slotMediaIds = slotCopy?.mediaIds ?? selectedMediaIds;
          const slotMedia = resolveSlotAssets(slotMediaIds, libraryItems);
          const storyReadiness = storyReadinessBySlot.get(slot.key) ?? STORY_READY;
          const primary = slotMedia[0] ?? null;
          const extraCount = slotMedia.length - 1;

          return (
            <div
              key={slot.key}
              className="rounded-lg border border-border overflow-hidden"
            >
              {/* Card header */}
              <button
                type="button"
                className="flex w-full items-center justify-between px-4 py-3 text-left transition-colors hover:bg-muted/50"
                onClick={() => toggleCard(slot.key)}
              >
                <div className="flex items-center gap-3">
                  {/* Status indicator */}
                  {status === 'generating' && (
                    <Loader2 className="size-4 animate-spin text-primary" aria-label="Generating" />
                  )}
                  {status === 'ready' && (
                    <Check className="size-4 text-emerald-500" aria-label="Ready" />
                  )}
                  {status === 'failed' && (
                    <X className="size-4 text-destructive" aria-label="Failed" />
                  )}
                  {status === 'pending' && (
                    <div className="size-4 rounded-full border-2 border-muted-foreground/30" aria-label="Pending" />
                  )}

                  {/* Date/time */}
                  <span className="text-sm font-medium text-foreground">
                    {slot.key === POST_NOW_SLOT_KEY ? 'Publish Now' : formatSlotHeader(slot)}
                  </span>

                  {/* Label badge */}
                  {slot.label && (
                    <span
                      className="rounded-full px-2 py-0.5 text-xs font-medium"
                      style={{ background: 'var(--c-orange-soft)', color: 'var(--c-orange)' }}
                    >
                      {slot.label}
                    </span>
                  )}

                  {/* Approved badge */}
                  {isApproved && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700">
                      <Check className="size-3" aria-hidden="true" /> Approved
                    </span>
                  )}
                </div>

                {isExpanded ? (
                  <ChevronUp className="size-4 text-muted-foreground" aria-hidden="true" />
                ) : (
                  <ChevronDown className="size-4 text-muted-foreground" aria-hidden="true" />
                )}
              </button>

              {cardProblems.has(slot.key) && (
                <ul
                  role="alert"
                  className="border-t px-4 py-2 text-xs"
                  style={{ background: 'var(--c-orange-soft)', borderColor: 'var(--c-orange)', color: 'var(--c-ink)' }}
                >
                  {cardProblems.get(slot.key)!.map((problem) => (
                    <li key={problem}>{problem}</li>
                  ))}
                </ul>
              )}

              {/* Card body (collapsible) */}
              {isExpanded && (
                <div className="border-t border-border px-4 py-3 space-y-3">
                  {/* Generating skeleton */}
                  {status === 'generating' && (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                      {platforms.map((platform) => (
                        <div key={platform} className="space-y-2 rounded-lg border border-border p-3">
                          <PlatformBadge platform={platform} showLabel />
                          <Skeleton className="h-4 w-full" />
                          <Skeleton className="h-4 w-3/4" />
                          <Skeleton className="h-4 w-5/6" />
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Failed state */}
                  {status === 'failed' && (
                    <div className="flex flex-col items-center gap-3 py-4">
                      <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive w-full">
                        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                        <span>{slotCopy?.error ?? 'Generation failed'}</span>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => handleRegenerateSlot(slot.key)}
                        disabled={isBusy}
                      >
                        <RotateCcw className="size-3.5 mr-1.5" aria-hidden="true" />
                        Retry
                      </Button>
                    </div>
                  )}

                  {/* Ready story state: media only, no generated copy */}
                  {status === 'ready' && slotCopy?.copy && isStorySchedule && (
                    <div className="space-y-3">
                      <div className="mx-auto w-full max-w-[260px]">
                        <MediaFrame
                          placement={previewPlacement}
                          size="preview"
                          className="rounded-md border-border bg-muted"
                        >
                          {/*
                            Preview the 1080x1920 crop, not previewUrl: previewUrl
                            resolves with feed ordering, which hoists the original
                            upload, so the overlay strip would sit on a different
                            edge from the image that actually publishes. With no
                            story crop there is nothing honest to draw over, so say
                            so rather than preview the feed image.
                          */}
                          {primary && primary.mediaType === 'image' && !primary.storyPreviewUrl ? (
                            <div className="flex size-full items-center justify-center p-3 text-center">
                              <span className="text-xs text-muted-foreground">
                                Story crop not ready. Pick another image.
                              </span>
                            </div>
                          ) : primary && primary.mediaType === 'image' && primary.storyPreviewUrl ? (
                            slotBannerConfig ? (
                              <BannerOverlay
                                mediaUrl={primary.storyPreviewUrl}
                                config={slotBannerConfig}
                                label={slotOverlayText}
                                alt="Story media"
                                className="size-full"
                              />
                            ) : (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={primary.storyPreviewUrl}
                                alt={primary.fileName ?? ''}
                                className="size-full object-contain"
                              />
                            )
                          ) : primary && primary.mediaType === 'video' ? (
                            <div className="flex size-full items-center justify-center">
                              <span className="text-xs text-muted-foreground">Video attached — no preview</span>
                            </div>
                          ) : (
                            <div className="flex size-full items-center justify-center">
                              <span className="text-xs text-muted-foreground">No media attached</span>
                            </div>
                          )}
                          {extraCount > 0 && (
                            <span className="absolute bottom-2 left-2 rounded-full bg-foreground/80 px-2 py-0.5 text-xs font-medium text-background">
                              +{extraCount} more
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => setMediaTargetSlot(slot.key)}
                            disabled={isBusy}
                            aria-haspopup="dialog"
                            className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-foreground px-2.5 py-1 text-xs font-semibold text-background shadow-sm transition hover:bg-foreground/90 disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            <ImagePlus className="size-3.5" aria-hidden="true" /> {primary ? 'Replace' : 'Add'}
                          </button>
                        </MediaFrame>
                      </div>
                      <div className="flex flex-wrap justify-center gap-2">
                        {platforms.map((platform) => (
                          <PlatformBadge key={platform} platform={platform} showLabel />
                        ))}
                      </div>
                      {/*
                        Story slots are force-approved by the auto-seed effect above,
                        so this input is gated on isBusy alone. Including isApproved
                        would leave it permanently read-only.
                      */}
                      <SlotOverlayInput
                        slotKey={slot.key}
                        value={slotCopy?.bannerTextOverride ?? ''}
                        autoLabel={autoOverlayLabel}
                        invalid={slotOverlayInvalid}
                        disabled={isBusy}
                        onChange={handleSlotBannerChange}
                      />
                      {/*
                        Only claim ready when the slot actually satisfies the
                        server's story media contract. Otherwise say which part
                        fails, because the alternative is a green badge on a
                        post that cannot be saved.
                      */}
                      {storyReadiness.ready ? (
                        <div className="flex items-center justify-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-700">
                          <Check className="size-4" aria-hidden="true" /> Story media ready to schedule
                        </div>
                      ) : (
                        <div
                          role="status"
                          className="flex items-start justify-center gap-1.5 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm font-medium text-destructive"
                        >
                          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                          <span>{storyReadiness.message}</span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Ready state: editable platform copy */}
                  {status === 'ready' && slotCopy?.copy && !isStorySchedule && (
                    <>
                      {jobLabel && (
                        <p className="text-xs text-muted-foreground">
                          Job: <span className="font-medium text-foreground">{jobLabel}</span>
                        </p>
                      )}

                      {/* Warnings */}
                      {(slotCopy.warnings?.length ?? 0) > 0 && (
                        <div className="space-y-1.5">
                          {slotCopy.warnings!.map((warning, i) => (
                            <div
                              key={i}
                              className="flex items-start gap-2 rounded-lg p-2.5 text-xs"
                              style={{ background: 'var(--c-orange-soft)', border: '1px solid var(--c-orange)', borderRadius: 'var(--r-lg)', color: 'var(--c-ink)' }}
                            >
                              <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                              <span>{warning}</span>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Platform columns */}
                      <div className="mx-auto w-full max-w-6xl">
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                          {platforms.map((platform) => {
                            const copy = slotCopy.copy?.[platform];
                            if (!copy) return null;
                            const finalPreview = composePublishBody(platform, copy, {
                              ctaLinks: contentBrief.ctaLinks,
                              contentType: contentBrief.contentType,
                              ctaLabel:
                                contentBrief.contentType === 'weekly_recurring'
                                  ? contentBrief.ctaLabel
                                  : undefined,
                            });

                            return (
                              <div key={platform} className="space-y-2 rounded-lg border border-border p-3">
                                <MediaFrame
                                  placement={previewPlacement}
                                  size="preview"
                                  className="rounded-md border-border bg-muted"
                                >
                                  {primary && primary.mediaType === 'image' && primary.previewUrl ? (
                                    // LinkedIn and Pinterest are sent the image without a banner.
                                    slotBannerConfig && !isSendPlatform(platform) ? (
                                      <BannerOverlay
                                        mediaUrl={primary.previewUrl}
                                        config={slotBannerConfig}
                                        label={slotOverlayText}
                                        alt="Post media"
                                        className="size-full"
                                      />
                                    ) : (
                                      // eslint-disable-next-line @next/next/no-img-element
                                      <img
                                        src={primary.previewUrl}
                                        alt={primary.fileName ?? ''}
                                        className="size-full object-contain"
                                      />
                                    )
                                  ) : primary && primary.mediaType === 'video' ? (
                                    <div className="flex size-full items-center justify-center">
                                      <span className="text-xs text-muted-foreground">Video attached — no preview</span>
                                    </div>
                                  ) : (
                                    <div className="flex size-full items-center justify-center">
                                      <span className="text-xs text-muted-foreground">No media attached</span>
                                    </div>
                                  )}
                                  {extraCount > 0 && (
                                    <span className="absolute bottom-2 left-2 rounded-full bg-foreground/80 px-2 py-0.5 text-xs font-medium text-background">
                                      +{extraCount} more
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setMediaTargetSlot(slot.key)}
                                    disabled={isBusy || isApproved}
                                    aria-haspopup="dialog"
                                    className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-foreground px-2.5 py-1 text-xs font-semibold text-background shadow-sm transition hover:bg-foreground/90 disabled:cursor-not-allowed disabled:opacity-60"
                                  >
                                    <ImagePlus className="size-3.5" aria-hidden="true" /> {primary ? 'Replace' : 'Add'}
                                  </button>
                                </MediaFrame>

                                <PlatformBadge platform={platform} showLabel />

                                <div className="min-w-0 space-y-1">
                                  <label
                                    className="text-xs font-medium text-muted-foreground"
                                    htmlFor={`publish-preview-${slot.key}-${platform}`}
                                  >
                                    Final publish preview
                                  </label>
                                  <textarea
                                    id={`publish-preview-${slot.key}-${platform}`}
                                    ref={autoResize}
                                    readOnly={isApproved}
                                    className={`flex w-full resize-y rounded-md border border-input px-3 py-2 text-sm leading-relaxed shadow-[0_1px_2px_0_rgb(0_0_0/0.04)] placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-all duration-150 max-h-[50vh] overflow-y-auto break-words ${isApproved ? 'bg-muted/40 cursor-not-allowed text-muted-foreground' : 'bg-card'}`}
                                    style={{ minHeight: '10rem' }}
                                    // Typed text is shown as typed; composing trims it, which
                                    // would swallow a space or new line at the end.
                                    value={copy.publishBodyOverride ?? finalPreview}
                                    onChange={(e) => {
                                      handleEditCopy(slot.key, platform, 'publishBodyOverride', e.target.value);
                                      autoResize(e.target);
                                    }}
                                  />
                                </div>
                                {platform === 'pinterest' && slotCopy.copy?.pinterest ? (
                                  <PinFields
                                    slotKey={slot.key}
                                    copy={slotCopy.copy.pinterest}
                                    postLink={contentBrief.ctaLinks?.facebook}
                                    defaults={pinDefaults}
                                    disabled={isApproved || isBusy}
                                    onChange={(field, value) => handleEditCopy(slot.key, 'pinterest', field, value)}
                                  />
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {/*
                        Mixed feed and story brief: one overlay input drives both
                        previews, so show the 9:16 crop the story will publish.
                      */}
                      {isMixedPlacement && (
                        <div className="mx-auto w-full max-w-6xl">
                          <p className="mb-2 text-xs font-medium text-muted-foreground">Story preview</p>
                          <div className="mx-auto w-full max-w-[200px]" data-testid="story-preview">
                            <MediaFrame
                              placement="story"
                              size="preview"
                              className="rounded-md border-border bg-muted"
                            >
                              {primary?.storyPreviewUrl ? (
                                slotBannerConfig ? (
                                  <BannerOverlay
                                    mediaUrl={primary.storyPreviewUrl}
                                    config={slotBannerConfig}
                                    label={slotOverlayText}
                                    alt="Story media"
                                    className="size-full"
                                  />
                                ) : (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img
                                    src={primary.storyPreviewUrl}
                                    alt={primary.fileName ?? ''}
                                    className="size-full object-contain"
                                  />
                                )
                              ) : (
                                <div className="flex size-full items-center justify-center p-3 text-center">
                                  <span className="text-xs text-muted-foreground">Story crop not ready</span>
                                </div>
                              )}
                            </MediaFrame>
                          </div>
                        </div>
                      )}

                      {/* Per-post image overlay (opt-in) */}
                      <SlotOverlayInput
                        slotKey={slot.key}
                        value={slotCopy?.bannerTextOverride ?? ''}
                        autoLabel={autoOverlayLabel}
                        invalid={slotOverlayInvalid}
                        disabled={isApproved || isBusy}
                        onChange={handleSlotBannerChange}
                      />

                      {/* Refine + approve controls */}
                      {isApproved ? (
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2">
                          <span className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700">
                            <Check className="size-4" aria-hidden="true" /> Approved — ready to schedule
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => handleToggleApprove(slot.key, false)}
                            disabled={isBusy}
                          >
                            Edit
                          </Button>
                        </div>
                      ) : (
                        <>
                          {/* Modifier chips for this slot */}
                          <div className="space-y-1.5">
                            <p className="text-xs font-medium text-muted-foreground">Refine this slot</p>
                            <div className="flex flex-wrap gap-1.5">
                              {MODIFIER_CHIPS.map((chip) => (
                                <button
                                  key={chip.id}
                                  type="button"
                                  className="rounded-full border border-border bg-card px-2.5 py-1 text-xs text-foreground transition-colors hover:border-primary hover:bg-primary/5 hover:text-primary"
                                  onClick={() => handleRegenerateSlot(slot.key, chip.modifier)}
                                  disabled={isBusy}
                                >
                                  {chip.label}
                                </button>
                              ))}
                              <button
                                type="button"
                                className="rounded-full border border-border bg-card px-2.5 py-1 text-xs text-foreground transition-colors hover:border-primary hover:bg-primary/5 hover:text-primary"
                                onClick={() => handleRegenerateSlot(slot.key)}
                                disabled={isBusy}
                              >
                                <RotateCcw className="mr-1 inline-block size-3" aria-hidden="true" />
                                Regenerate
                              </button>
                            </div>
                          </div>
                          {/* Approve this card */}
                          <div className="flex justify-end">
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => handleToggleApprove(slot.key, true)}
                              disabled={isBusy || slotOverlayInvalid || cardProblems.has(slot.key)}
                            >
                              <Check className="size-3.5 mr-1.5" aria-hidden="true" /> Approve this post
                            </Button>
                          </div>
                        </>
                      )}
                    </>
                  )}

                  {/* Pending state */}
                  {status === 'pending' && (
                    <p className="text-sm text-muted-foreground py-2">
                      Waiting for generation...
                    </p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Final action buttons */}
      <div className="flex flex-col gap-2 pt-4 border-t border-border sm:flex-row sm:justify-end sm:items-center">
        <span className="text-xs text-muted-foreground mr-auto hidden sm:block">
          {isStorySchedule
            ? `${readyCount} of ${totalCount} story slot${totalCount === 1 ? '' : 's'} ready`
            : `${approvedCount} approved · ${readyCount} of ${totalCount} ready`}
        </span>

        {renderSaveDraftButton()}

        {publishMode === 'now' ? (
          <Button
            type="button"
            onClick={async () => {
              // Double-submit guard (F7): ignore re-entry if a queue is in flight.
              if (isQueueing) return;
              setIsQueueing(true);
              try { await onQueueAll(); } finally { setIsQueueing(false); }
            }}
            disabled={
              isBusy ||
              !contentId ||
              approvedCount === 0 ||
              blockStoryScheduling ||
              platformsWithoutCopy.length > 0 ||
              sendBlockers.length > 0 ||
              hasBlockedCard ||
              (!isStorySchedule && isContextStale)
            }
            size="lg"
          >
            {isQueueing ? (
              <Loader2 className="size-4 mr-1.5 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="size-4 mr-1.5" aria-hidden="true" />
            )}
            {isStorySchedule ? `Post stories (${approvedCount})` : `Post approved (${approvedCount})`}
          </Button>
        ) : (
          <Button
            type="button"
            onClick={async () => {
              // Double-submit guard (F7): ignore re-entry if scheduling is in flight.
              if (isScheduling) return;
              setIsScheduling(true);
              try { await onScheduleAll(); } finally { setIsScheduling(false); }
            }}
            disabled={
              isBusy ||
              !contentId ||
              approvedCount === 0 ||
              blockStoryScheduling ||
              platformsWithoutCopy.length > 0 ||
              sendBlockers.length > 0 ||
              hasBlockedCard ||
              (!isStorySchedule && isContextStale)
            }
            size="lg"
          >
            {isScheduling ? (
              <Loader2 className="size-4 mr-1.5 animate-spin" aria-hidden="true" />
            ) : (
              <CalendarClock className="size-4 mr-1.5" aria-hidden="true" />
            )}
            {isStorySchedule ? `Schedule stories (${approvedCount})` : `Schedule approved (${approvedCount})`}
          </Button>
        )}
      </div>

      {/* Per-card media swap modal */}
      {mediaTargetSlot ? (() => {
        const targetSlot = effectiveSlots.find((s) => s.key === mediaTargetSlot);
        const targetCopy = generatedSlotCopies.find((sc) => sc.slotKey === mediaTargetSlot);
        return (
          <SlotMediaModal
            title={targetSlot?.label ?? contentBrief.title ?? 'This post'}
            accountId={accountId}
            campaignName={contentBrief.title}
            libraryItems={libraryItems ?? []}
            onLibraryItemsChange={onLibraryUpdate}
            selectedMediaIds={targetCopy?.mediaIds ?? selectedMediaIds}
            onMediaChange={(ids) => handleSlotMediaChange(mediaTargetSlot, ids)}
            onClose={() => setMediaTargetSlot(null)}
            singleImage={platforms.some(isMetaPlatform)}
          />
        );
      })() : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Per-slot media swap modal — reuses MediaPicker (library browse + upload)
// ---------------------------------------------------------------------------

interface SlotMediaModalProps {
  title: string;
  accountId: string;
  campaignName?: string;
  libraryItems: MediaAssetSummary[];
  onLibraryItemsChange?: Dispatch<SetStateAction<MediaAssetSummary[]>>;
  selectedMediaIds: string[];
  onMediaChange: (ids: string[]) => void;
  onClose: () => void;
  singleImage: boolean;
}

function SlotMediaModal({
  title,
  accountId,
  campaignName,
  libraryItems,
  onLibraryItemsChange,
  selectedMediaIds,
  onMediaChange,
  onClose,
  singleImage,
}: SlotMediaModalProps): React.JSX.Element | null {
  useEffect(() => {
    const handleKeydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeydown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', handleKeydown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="Close media picker"
        className="absolute inset-0 z-0 bg-foreground/50 backdrop-blur-sm"
      />
      <div className="relative z-10 my-6 w-full max-w-2xl overflow-hidden rounded-lg bg-card shadow-2xl ring-1 ring-border">
        <header className="flex items-start justify-between gap-4 border-b border-border px-6 py-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Media for this post</p>
            <h2 className="text-lg font-semibold text-foreground">{title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-border p-1.5 text-muted-foreground transition hover:text-foreground"
            aria-label="Close media picker"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </header>
        <div className="max-h-[80vh] overflow-y-auto p-6">
          <MediaPicker
            accountId={accountId}
            campaignName={campaignName}
            libraryItems={libraryItems}
            onLibraryItemsChange={onLibraryItemsChange}
            selectedMediaIds={selectedMediaIds}
            onMediaChange={onMediaChange}
            singleImage={singleImage}
          />
        </div>
        <footer className="flex justify-end gap-2 border-t border-border px-6 py-4">
          <Button type="button" onClick={onClose}>Done</Button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
