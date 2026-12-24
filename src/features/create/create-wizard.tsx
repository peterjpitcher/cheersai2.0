'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronLeft, Loader2 } from 'lucide-react';
import { DateTime } from 'luxon';

import { Button } from '@/components/ui/button';
import { useToast } from '@/components/providers/toast-provider';
import { useAutoSaveDraft } from '@/lib/content/draft-autosave';
import { restoreDraft } from '@/lib/content/draft-restore';
import { UNCONFIRMED_MESSAGE } from '@/hooks/use-action';
import { reportBrowserError } from '@/lib/sentry/browser';
import { unstable_rethrow } from 'next/navigation';
import { createDraft, getDraft, createScheduledBatch } from '@/app/actions/content';
import { attachMediaToContent } from '@/app/actions/media';
import { getCreateModalData, getCreateModalSettings } from '@/features/create/create-modal-actions';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { noTimeLeftOn, slotForDate } from '@/features/create/initial-date';
import { firstErrorMessage } from '@/features/create/forms/first-error';
import { getContentTypeDefaults } from '@/features/create/content-type-defaults';
import type { MediaAssetSummary } from '@/lib/library/data';
import type { AccountBannerDefaults } from '@/lib/banner/config';
import { contentBriefSubmissionSchema } from '@/features/create/schemas/content-schemas';
import type { ContentBrief, ContentBriefInput } from '@/features/create/schemas/content-schemas';
import { buildWeeklyMultiDaySuggestions, weeklySeedSignature } from '@/features/create/schedule/suggestion-utils';
import type {
  ContentType,
  DraftState,
  GenerationBatchContext,
  MetaPlatform,
  ScheduleSlot,
  SlotGeneratedCopy,
} from '@/types/content';
import { DEFAULT_POST_TIME, DEFAULT_TIMEZONE, WEEKLY_MAX_OCCURRENCES } from '@/lib/constants';

import { BriefStep } from '@/features/create/steps/brief-step';
import {
  decideArtworkSelection,
  mergeLibraryItems,
  type ArtworkAttribution,
} from '@/features/create/artwork-selection';
import { isGenerationContextStale, POST_NOW_SLOT_KEY } from '@/features/create/generation-context';
import type { ArtworkUiState, ArtworkUiStatus } from '@/features/create/artwork-status';
import { GenerateStep } from '@/features/create/steps/generate-step';
import { MediaStep } from '@/features/create/steps/media-step';
import { ScheduleStep } from '@/features/create/steps/schedule-step';
import { META_PLATFORMS } from '@/lib/platforms/registry';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const STEP_LABELS = ['Brief', 'Media', 'Schedule', 'Generate'] as const;

const CONTENT_TYPE_LABELS: Record<string, string> = {
  instant_post: 'Instant Post',
  story: 'Story',
  event: 'Event',
  promotion: 'Promotion',
  weekly_recurring: 'Weekly Recurring',
};

const STEP_ANIMATION = {
  initial: (direction: number) => ({ x: direction > 0 ? 80 : -80, opacity: 0 }),
  animate: { x: 0, opacity: 1 },
  exit: (direction: number) => ({ x: direction > 0 ? -80 : 80, opacity: 0 }),
  transition: { duration: 0.25, ease: 'easeInOut' as const },
};

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface CreateWizardProps {
  initialDraftId?: string;
  accountId: string;
  onClose: () => void;
  /** After "Save as Draft"; without it the wizard just closes. */
  onDraftSaved?: () => void;
  /** The London day (yyyy-MM-dd) a new post was asked for. Ignored when resuming a draft. */
  initialDate?: string;
  /** The id of a draft this wizard made, before it goes in the address. */
  onDraftCreated?: (draftId: string) => void;
}

/** Quiet time after a change before it is saved. */
const AUTOSAVE_DELAY_MS = 800;

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * 4-step create wizard: Brief -> Media -> Schedule -> Generate.
 *
 * Manages step navigation, form state via React Hook Form + Zod, auto-save on
 * step transitions (D-03), and draft resume via initialDraftId.
 * Media and schedule context collected before AI generation so copy can be
 * written with the actual publishing context in mind.
 */
export function CreateWizard({ initialDraftId, initialDate, accountId, onClose, onDraftSaved, onDraftCreated }: CreateWizardProps): React.JSX.Element {
  const [currentStep, setCurrentStep] = useState(0);
  const [direction, setDirection] = useState(1);
  const [draftId, setDraftId] = useState<string | null>(initialDraftId ?? null);
  const [isCreatingDraft, setIsCreatingDraft] = useState(false);
  // A second press of Next before the first draft exists must not make another.
  const creatingDraftRef = useRef(false);
  // Held for the whole of a move forward, so a double press cannot skip a step.
  const advancingRef = useRef(false);
  const [isAdvancing, setIsAdvancing] = useState(false);
  const { confirm, confirmDialog } = useConfirm();
  const openedForDate = initialDraftId ? undefined : initialDate;
  // Read once: putting the new draft's id in the address later hands it back as
  // a prop, which must not reload the draft over what is being typed.
  const resumeIdRef = useRef(initialDraftId);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed'>(initialDraftId ? 'loading' : 'ready');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  /** Pictures the resumed draft uses, which may be older than the list loaded. */
  const resumedMediaIdsRef = useRef<string[]>([]);
  /** While the draft is being turned into posts, and after, nothing is auto-saved. */
  const finishedRef = useRef(false);
  const unsavedRef = useRef(false);
  const [selectedMediaIds, setSelectedMediaIds] = useState<string[]>([]);
  const [selectedSlots, setSelectedSlots] = useState<ScheduleSlot[]>(() => {
    const slot = slotForDate(openedForDate, 'instant_post');
    return slot ? [slot] : [];
  });
  const [generatedSlotCopies, setGeneratedSlotCopies] = useState<SlotGeneratedCopy[]>([]);
  const [lastGenerationContext, setLastGenerationContext] = useState<GenerationBatchContext | null>(null);
  const [isSubmitting] = useState(false);
  const [libraryItems, setLibraryItems] = useState<MediaAssetSummary[]>([]);
  const [artworkReplacement, setArtworkReplacement] = useState<MediaAssetSummary | null>(null);
  const [artworkState, setArtworkState] = useState<ArtworkUiState | null>(null);
  // A ref rather than state: it is read inside a setSelectedMediaIds updater,
  // where a state variable would be a stale closure, and nothing renders from it.
  const artworkAttributionRef = useRef<ArtworkAttribution | null>(null);
  // The active brand's default event venue, loaded with the media library below.
  const defaultEventVenueRef = useRef('');
  const [bannerDefaults, setBannerDefaults] = useState<AccountBannerDefaults | null>(null);
  const toast = useToast();

  // Opened from today with no time left to post: say so, and start on tomorrow.
  const toldTomorrowRef = useRef(false);
  useEffect(() => {
    if (toldTomorrowRef.current || !noTimeLeftOn(openedForDate, 'instant_post')) return;
    toldTomorrowRef.current = true;
    toast.info('There is no time left to post today, so this starts on tomorrow.');
  }, [openedForDate, toast]);

  const { save, adopt, isSaving, lastError: saveError, conflict } = useAutoSaveDraft(draftId);
  /** Set by a load: the next state built is what is already stored. */
  const loadedRevisionRef = useRef<{ revision: string | null } | null>(null);
  const [weeklySeed, setWeeklySeed] = useState<string | null>(null);

  /** A call that did not come back may or may not have happened: say so and stay put. */
  const callUnconfirmed = useCallback(
    (error: unknown) => {
      unstable_rethrow(error);
      reportBrowserError(error);
      toast.error(UNCONFIRMED_MESSAGE);
    },
    [toast],
  );

  // ContentBrief is a discriminated union with default fields, so the Zod
  // input type differs from the output type. We type the form as ContentBriefInput
  // and cast the resolver to satisfy both React Hook Form and Zod.
  const form = useForm<ContentBriefInput>({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolver: zodResolver(contentBriefSubmissionSchema) as any,
    defaultValues: {
      contentType: 'instant_post',
      title: '',
      prompt: '',
      platforms: [...META_PLATFORMS],
      tone: 'friendly_warm',
      lengthPreference: 'standard',
      includeHashtags: true,
      includeEmojis: true,
      ctaStyle: 'default',
      proofPoints: [],
      publishMode: slotForDate(openedForDate, 'instant_post') ? 'schedule' : 'now',
    },
    mode: 'onTouched',
  });

  const watchedContentType = useWatch({ control: form.control, name: 'contentType' }) as string;
  const watchedPublishMode = (useWatch({ control: form.control, name: 'publishMode' }) as 'now' | 'schedule') ?? 'now';

  // -----------------------------------------------------------------------
  // Resume existing draft
  // -----------------------------------------------------------------------

  useEffect(() => {
    const resumeId = resumeIdRef.current;
    if (!resumeId) return;
    let cancelled = false;

    async function loadDraft(id: string): Promise<void> {
      let failure: string | null = 'We could not load your draft. Please try again.';
      try {
        const result = await getDraft(id);
        if (cancelled) return;
        const draft = result.data ? restoreDraft(result.data) : null;
        if (draft) {
          setCurrentStep(draft.step);
          form.reset(draft.brief as ContentBriefInput);
          // Everything is set, not only what is there, so a reload replaces it all.
          setSelectedMediaIds(draft.selectedMediaIds ?? []);
          setSelectedSlots([]);
          setGeneratedSlotCopies([]);
          setLastGenerationContext(null);
          loadedRevisionRef.current = { revision: draft.revision ?? null };
          // An older draft that already has dates counts as seeded.
          setWeeklySeed(draft.weeklySeed
            ?? (draft.selectedSlots?.length ? weeklySeedSignature(draft.brief) : null));
          resumedMediaIdsRef.current = [
            ...(draft.selectedMediaIds ?? []),
            ...(draft.generatedSlotCopies ?? []).flatMap((slot) => slot.mediaIds ?? []),
          ];

          // Multi-slot restore (canonical path)
          if (draft.selectedSlots) {
            setSelectedSlots(draft.selectedSlots);
          } else if (draft.scheduledAt) {
            // Legacy single-slot: migrate to ScheduleSlot format
            const dt = DateTime.fromISO(draft.scheduledAt, { zone: DEFAULT_TIMEZONE });
            const migratedSlot: ScheduleSlot = {
              key: `migrated:${draft.scheduledAt}`,
              date: dt.toFormat('yyyy-MM-dd'),
              time: dt.toFormat('HH:mm'),
              source: 'migrated',
            };
            setSelectedSlots([migratedSlot]);
          }

          // Generated copy restore
          if (draft.generatedSlotCopies) {
            setGeneratedSlotCopies(draft.generatedSlotCopies);
          } else if (draft.generatedCopy) {
            // Legacy single-copy: wrap into a single SlotGeneratedCopy entry
            const slotKey = draft.selectedSlots?.[0]?.key
              ?? (draft.scheduledAt ? `migrated:${draft.scheduledAt}` : 'now');
            setGeneratedSlotCopies([{
              slotKey,
              scheduledAt: draft.scheduledAt ?? null,
              copy: draft.generatedCopy,
              warnings: [],
              status: 'ready',
            }]);
          }

          if (draft.lastGenerationContext) {
            setLastGenerationContext(draft.lastGenerationContext);
          }
          setLoadState('ready');
          return;
        }
        failure = result.error
          ?? 'This draft was saved in a way that cannot be reopened. Delete it in Drafts and start again.';
      } catch (error) {
        console.error('[create-wizard] failed to load the draft', error);
      }
      if (cancelled) return;
      setLoadError(failure);
      setLoadState('failed');
    }

    void loadDraft(resumeId);
    return () => {
      cancelled = true;
    };
  }, [form, loadAttempt]);

  // -----------------------------------------------------------------------
  // Load settings on open, and the media library when a step needs it
  // -----------------------------------------------------------------------

  useEffect(() => {
    if (!accountId || loadState !== 'ready') return;
    getCreateModalSettings()
      .then((data) => {
        if (data.bannerDefaults) setBannerDefaults(data.bannerDefaults);
        defaultEventVenueRef.current = data.defaultEventVenue ?? '';
      })
      .catch((error) => {
        console.error('[create-wizard] failed to load posting settings', error);
        toast.error('Couldn’t load your posting settings', { description: 'Try refreshing before you schedule.' });
      });
  }, [accountId, toast, loadState]);

  const needsLibrary = currentStep >= 1;
  const libraryRequestedRef = useRef(false);
  const [isLibraryLoading, setIsLibraryLoading] = useState(false);

  useEffect(() => {
    if (!accountId || loadState !== 'ready' || !needsLibrary || libraryRequestedRef.current) return;
    libraryRequestedRef.current = true;
    setIsLibraryLoading(true);
    getCreateModalData(resumedMediaIdsRef.current)
      .then((data) => {
        // Merge, never replace. This resolves after mount, and an event-artwork
        // import can finish first: replacing the list would drop the freshly
        // imported asset while its id stayed selected, leaving the later steps
        // showing a selection they cannot render.
        setLibraryItems((current) => mergeLibraryItems(current, data.mediaAssets));
      })
      .catch((error) => {
        // Non-blocking, as uploads still work, but shown: a silent failure here
        // leaves the library empty and every preview reads "No media attached".
        console.error('[create-wizard] failed to load media library', error);
        libraryRequestedRef.current = false;
        toast.error('Couldn’t load your media library', {
          description: 'You can still upload, but existing media may not appear. Try refreshing.',
        });
      })
      .finally(() => setIsLibraryLoading(false));
  }, [accountId, toast, loadState, needsLibrary, loadAttempt]);

  // -----------------------------------------------------------------------
  // Auto-save helper
  // -----------------------------------------------------------------------

  const buildDraftState = useCallback((targetStep?: number): DraftState => {
    // Compute legacy scheduledAt from first slot for backwards compat
    const firstSlot = selectedSlots[0];
    const legacyScheduledAt = firstSlot
      ? DateTime.fromISO(`${firstSlot.date}T${firstSlot.time}`, { zone: DEFAULT_TIMEZONE }).toISO() ?? undefined
      : undefined;

    // Compute legacy generatedCopy from first slot's copy
    const firstSlotCopy = generatedSlotCopies.find(sc => sc.status === 'ready' && sc.copy);
    const legacyGeneratedCopy = firstSlotCopy?.copy ?? undefined;

    return {
      step: targetStep ?? currentStep,
      contentType: form.getValues('contentType') as ContentType,
      brief: form.getValues() as unknown as Record<string, unknown>,
      selectedMediaIds: selectedMediaIds.length > 0 ? selectedMediaIds : undefined,
      // Multi-slot (canonical)
      selectedSlots: selectedSlots.length > 0 ? selectedSlots : undefined,
      generatedSlotCopies: generatedSlotCopies.length > 0 ? generatedSlotCopies : undefined,
      lastGenerationContext: lastGenerationContext ?? undefined,
      weeklySeed: weeklySeed ?? undefined,
      // Legacy single-slot (backwards compat)
      scheduledAt: legacyScheduledAt,
      generatedCopy: legacyGeneratedCopy,
    };
  }, [currentStep, form, selectedMediaIds, selectedSlots, generatedSlotCopies, lastGenerationContext, weeklySeed]);

  // Saved shortly after any change, so closing or refreshing loses nothing.
  const formValues = useWatch({ control: form.control });

  const latestRef = useRef({ save, buildDraftState, draftId });
  // Declared before the effects that read it, so they always see this render's values.
  useEffect(() => {
    latestRef.current = { save, buildDraftState, draftId };
  });

  useEffect(() => {
    if (!draftId || loadState !== 'ready') return;
    // Opening a draft is not a change, so it is not saved back.
    if (loadedRevisionRef.current) {
      adopt(latestRef.current.buildDraftState(), loadedRevisionRef.current.revision);
      loadedRevisionRef.current = null;
      return;
    }
    unsavedRef.current = true;
    const timer = setTimeout(() => {
      // While posts are being made nothing is saved, so it stays unsaved.
      if (finishedRef.current) return;
      unsavedRef.current = false;
      void latestRef.current.save(latestRef.current.buildDraftState());
    }, AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [draftId, loadState, buildDraftState, formValues, adopt]);

  // Leaving by the menu cancels the timer above, so what is waiting goes now.
  useEffect(
    () => () => {
      const { save: saveNow, buildDraftState: build, draftId: id } = latestRef.current;
      if (id && unsavedRef.current && !finishedRef.current) void saveNow(build());
    },
    [],
  );

  // Warn before the tab closes over work that is not saved yet.
  const isDirty = form.formState.isDirty;
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent): void => {
      if (finishedRef.current) return;
      const unsaved = latestRef.current.draftId
        ? unsavedRef.current || isSaving || Boolean(saveError)
        : isDirty;
      if (unsaved) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [isDirty, isSaving, saveError]);

  // -----------------------------------------------------------------------
  // Navigation
  // -----------------------------------------------------------------------

  // -----------------------------------------------------------------------
  // Event artwork import
  //
  // Owned here rather than in the Brief step because the request outlives that
  // step: an import takes seconds, and the user is free to move on to Media
  // while it runs. Started from the step, it would be cancelled by unmount and
  // the artwork would never arrive.
  // -----------------------------------------------------------------------

  const artworkRequestRef = useRef<{ token: number; eventId: string } | null>(null);
  const artworkTokenRef = useRef(0);

  const applyArtworkAsset = useCallback(
    (asset: MediaAssetSummary, eventId: string) => {
      // Merge before selecting. The later steps resolve selected ids against
      // this list, so selecting an id the list does not carry shows a post with
      // no image and no story readiness.
      setLibraryItems((current) => mergeLibraryItems(current, [asset]));

      setSelectedMediaIds((current) => {
        const decision = decideArtworkSelection({
          currentSelection: current,
          attribution: artworkAttributionRef.current,
          assetId: asset.id,
          eventId,
        });

        // Which event's artwork put the current selection there. Without it an
        // auto-attached image is indistinguishable from one the user chose, and
        // the next event import would quietly overwrite their choice.
        artworkAttributionRef.current = decision.attribution;
        setArtworkReplacement(decision.offerReplace ? asset : null);

        return decision.selection;
      });
    },
    [],
  );

  const handleImportArtwork = useCallback(
    async (event: { eventId: string; eventSlug?: string }) => {
      const token = ++artworkTokenRef.current;
      artworkRequestRef.current = { token, eventId: event.eventId };
      setArtworkReplacement(null);
      setArtworkState({ status: 'loading', warning: null });

      try {
        const response = await fetch('/api/create/event-artwork', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(event),
        });

        const result = (await response.json()) as {
          status?: string;
          asset?: MediaAssetSummary | null;
          warning?: string | null;
        };

        // Drop a result the user has already moved past. Applying it would
        // attach the previous event's artwork to the post they are writing now.
        const pending = artworkRequestRef.current;
        if (!pending || pending.token !== token || pending.eventId !== event.eventId) {
          return;
        }

        if (result.asset && (result.status === 'imported' || result.status === 'reused' || result.status === 'partial')) {
          applyArtworkAsset(result.asset, event.eventId);
        }

        setArtworkState({
          status: (result.status as ArtworkUiStatus) ?? 'failed',
          warning: result.warning ?? null,
        });
      } catch (error) {
        console.error('[create-wizard] artwork import failed', error);
        if (artworkRequestRef.current?.token === token) {
          setArtworkState({
            status: 'failed',
            warning: 'Event artwork could not be imported. Add media in the next step.',
          });
        }
      }
    },
    [applyArtworkAsset],
  );

  /** Explicit swap, offered only when the user's own media was left alone. */
  const handleUseArtwork = useCallback(() => {
    const asset = artworkReplacement;
    const pending = artworkRequestRef.current;
    if (!asset || !pending) return;

    setLibraryItems((current) => mergeLibraryItems(current, [asset]));
    setSelectedMediaIds([asset.id]);
    artworkAttributionRef.current = { eventId: pending.eventId, assetId: asset.id };
    setArtworkReplacement(null);
  }, [artworkReplacement]);

  const handleContentTypeChange = useCallback(
    async (type: ContentType) => {
      // Pressing the type already chosen clears nothing.
      if (generatedSlotCopies.some((copy) => copy.copy)) {
        if (type === form.getValues('contentType')) return;
        const sure = await confirm({
          title: 'Change the type of post?',
          description: 'The posts written for this one, and your edits to them, will be cleared.',
          confirmLabel: 'Change and clear',
        });
        if (!sure) return;
      }

      // Switching content type invalidates any slots/copy derived for the old
      // type (e.g. weekly's auto-derived occurrences must not leak onto an event).
      const openedSlot = slotForDate(openedForDate, type);
      setSelectedSlots(openedSlot ? [openedSlot] : []);
      setGeneratedSlotCopies([]);
      setLastGenerationContext(null);
      setWeeklySeed(null);

      // Reset form to match new content type defaults while preserving shared fields
      const currentValues = form.getValues();
      const sharedFields = {
        title: currentValues.title,
        prompt: currentValues.prompt,
        platforms: type === 'story'
          ? [...META_PLATFORMS]
          : (currentValues.platforms ?? [...META_PLATFORMS]),
        tone: currentValues.tone,
        toneChosen: currentValues.toneChosen,
        lengthPreference: currentValues.lengthPreference,
        includeHashtags: currentValues.includeHashtags,
        includeEmojis: currentValues.includeEmojis,
        ctaStyle: currentValues.ctaStyle,
        proofPoints: currentValues.proofPoints,
      };

      form.reset({
        contentType: type,
        ...sharedFields,
        ...getContentTypeDefaults(type, { defaultEventVenue: defaultEventVenueRef.current }),
        ...(openedSlot && type === 'instant_post' ? { publishMode: 'schedule' } : {}),
      } as ContentBriefInput);
    },
    [form, generatedSlotCopies, confirm, openedForDate],
  );

  const advance = useCallback(async () => {
    const target = Math.min(currentStep + 1, STEP_LABELS.length - 1);
    // Step 0 → 1 (Brief → Media): validate brief, create draft if needed
    if (currentStep === 0) {
      const valid = await form.trigger();
      if (!valid) {
        // Always said: the field at fault may be off screen or not show its own message.
        toast.error(firstErrorMessage(form.control._formState.errors) ?? 'Check the brief and try again.');
        return;
      }

      // Weekly recurring: block progression when the day/end-date settings
      // produce zero occurrences or more than the 12-post cap (the pure Zod
      // schema can't check this because the count depends on "now").
      if (form.getValues('contentType') === 'weekly_recurring') {
        const v = form.getValues() as unknown as Record<string, unknown>;
        const count = buildWeeklyMultiDaySuggestions({
          startDate: DateTime.now().setZone(DEFAULT_TIMEZONE).toFormat('yyyy-MM-dd'),
          daysOfWeek: (v.daysOfWeek as number[]) ?? [],
          time: (v.time as string) ?? DEFAULT_POST_TIME,
          endDate: (v.endDate as string) ?? '',
          timezone: DEFAULT_TIMEZONE,
        }).length;
        if (count < 1) {
          toast.error('Pick at least one day and an end date that schedules a post.');
          return;
        }
        if (count > WEEKLY_MAX_OCCURRENCES) {
          toast.error(`That’s more than ${WEEKLY_MAX_OCCURRENCES} posts. Shorten the date range or remove a day.`);
          return;
        }
      }

      if (!draftId) {
        if (creatingDraftRef.current) return;
        creatingDraftRef.current = true;
        setIsCreatingDraft(true);
        let result: Awaited<ReturnType<typeof createDraft>>;
        try {
          result = await createDraft(form.getValues());
        } catch (error) {
          // A thrown server action reaches the browser as technical text: never show it.
          unstable_rethrow(error);
          reportBrowserError(error);
          result = { error: 'We could not save your draft. Please try again.' };
        } finally {
          setIsCreatingDraft(false);
          creatingDraftRef.current = false;
        }

        if (result.error || !result.id) {
          toast.error(result.error ?? 'Failed to create draft');
          return;
        }
        setDraftId(result.id);
        onDraftCreated?.(result.id);
        // In the address, so a refresh resumes this draft instead of starting again.
        if (window.location.pathname === '/create') {
          window.history.replaceState(null, '', `/create?draft=${result.id}`);
        }
        // Save full draft state immediately with target step
        void save({
          step: 1,
          contentType: form.getValues('contentType') as ContentType,
          brief: form.getValues() as unknown as Record<string, unknown>,
          selectedMediaIds: selectedMediaIds.length > 0 ? selectedMediaIds : undefined,
          selectedSlots: selectedSlots.length > 0 ? selectedSlots : undefined,
        }, result.id);
      } else {
        save(buildDraftState(1));
      }
    } else if (currentStep === 1) {
      // Step 1 → 2 (Media → Schedule): persist media attachments
      if (draftId) {
        try {
          const result = await attachMediaToContent(draftId, selectedMediaIds);
          if (result.error) {
            toast.error('Could not add your images', { description: result.error });
          }
        } catch (error) {
          callUnconfirmed(error);
          return;
        }
      }
      save(buildDraftState(2));
    } else if (currentStep === 2) {
      // Step 2 → 3 (Schedule → Generate): validate slots and sync form values
      const isInstantNow =
        form.getValues('contentType') === 'instant_post' &&
        (form.getValues('publishMode') ?? 'now') === 'now';

      if (!isInstantNow) {
        // Validate at least one slot selected for schedule mode
        if (selectedSlots.length === 0) {
          toast.error('Select at least one date to schedule');
          return;
        }
      }

      // Sync form values for instant posts
      if (form.getValues('contentType') === 'instant_post') {
        const mode = selectedSlots.length > 0 ? 'schedule' : 'now';
        form.setValue('publishMode', mode);
        if (selectedSlots.length > 0) {
          const firstSlot = selectedSlots[0];
          const iso = DateTime.fromISO(`${firstSlot.date}T${firstSlot.time}`, { zone: DEFAULT_TIMEZONE }).toISO();
          form.setValue('scheduledFor', iso ?? undefined);
        }
      }
      save(buildDraftState(3));
    } else {
      save(buildDraftState());
    }

    setDirection(1);
    setCurrentStep(target);
  }, [currentStep, draftId, form, save, buildDraftState, selectedMediaIds, selectedSlots, toast, onDraftCreated, callUnconfirmed]);

  const goNext = useCallback(async () => {
    if (advancingRef.current) return;
    advancingRef.current = true;
    setIsAdvancing(true);
    try {
      await advance();
    } finally {
      advancingRef.current = false;
      setIsAdvancing(false);
    }
  }, [advance]);

  const goBack = useCallback(() => {
    save(buildDraftState());
    setDirection(-1);
    setCurrentStep((prev) => Math.max(prev - 1, 0));
  }, [save, buildDraftState]);

  /** Drop what is here and open the draft as it was last saved. */
  const reloadDraft = useCallback(() => {
    resumeIdRef.current = draftId ?? undefined;
    unsavedRef.current = false;
    libraryRequestedRef.current = false;
    setLoadState('loading');
    setLoadAttempt((n) => n + 1);
  }, [draftId]);

  /**
   * The approved posts for the dates chosen now, each at its date's time. A
   * removed date's words are kept on the draft but never sent.
   */
  const approvedSlotCopies = (postNowAt: string | null) =>
    generatedSlotCopies.flatMap((sc) => {
      // A story carries no words, so its empty copy is made here and never stored.
      const copy = sc.storyOnly ? { facebook: { body: '' }, instagram: { body: '' } } : sc.copy;
      if (sc.approved !== true || sc.status !== 'ready' || !copy) return [];
      const slot = selectedSlots.find((candidate) => candidate.key === sc.slotKey);
      if (!slot && (selectedSlots.length > 0 || sc.slotKey !== POST_NOW_SLOT_KEY)) return [];
      const scheduledAt = slot
        ? DateTime.fromISO(`${slot.date}T${slot.time}`, { zone: DEFAULT_TIMEZONE }).toISO()
        : sc.scheduledAt ?? postNowAt;
      return [{
        slotKey: sc.slotKey,
        scheduledAt: scheduledAt!,
        label: sc.label,
        copy,
        mediaIds: sc.mediaIds ?? selectedMediaIds,
        bannerTextOverride: sc.bannerTextOverride,
      }];
    });

  // -----------------------------------------------------------------------
  // Progress fraction
  // -----------------------------------------------------------------------

  const progressFraction = (currentStep + 1) / STEP_LABELS.length;

  // -----------------------------------------------------------------------
  // Render
  // -----------------------------------------------------------------------

  // The blank form is never shown over a draft that has not loaded: it would
  // save over it.
  if (loadState === 'loading') {
    return (
      <p role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--c-ink-3)' }}>
        <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        Loading your draft...
      </p>
    );
  }
  if (loadState === 'failed') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 12 }}>
        <p role="alert" style={{ color: 'var(--c-claret)' }}>{loadError}</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <Button type="button" variant="amber" className="max-md:min-h-11" onClick={() => { setLoadState('loading'); setLoadAttempt((n) => n + 1); }}>
            Try again
          </Button>
          <Button type="button" variant="ghost" className="max-md:min-h-11" onClick={onClose}>
            Back to planner
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      {/* Breadcrumb + eyebrow */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <p className="eyebrow">
          Create &middot; {CONTENT_TYPE_LABELS[form.getValues('contentType')] ?? 'Content'} &middot; Step {currentStep + 1} of {STEP_LABELS.length}
        </p>
        <h1
          style={{
            fontSize: 22,
            fontWeight: 600,
            color: 'var(--c-ink)',
            margin: 0,
            lineHeight: 1.3,
          }}
        >
          What are <span style={{ color: 'var(--c-orange)' }}>we</span> saying today?
        </h1>
      </div>

      {/* Progress bar */}
      <div
        style={{
          height: 4,
          backgroundColor: 'var(--c-paper-2)',
          borderRadius: 2,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            height: '100%',
            width: `${progressFraction * 100}%`,
            backgroundColor: 'var(--c-orange)',
            borderRadius: 2,
            transition: 'width 300ms ease',
          }}
        />
      </div>

      {/* Step labels */}
      <nav aria-label="Wizard progress">
        <ol
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            listStyle: 'none',
            padding: 0,
            margin: 0,
          }}
        >
          {STEP_LABELS.map((label, index) => {
            const isActive = index === currentStep;
            const isCompleted = index < currentStep;
            return (
              <li
                key={label}
                style={{
                  fontSize: 12,
                  fontWeight: isActive ? 600 : 500,
                  color: isActive
                    ? 'var(--c-orange)'
                    : isCompleted
                      ? 'var(--c-ink)'
                      : 'var(--c-ink-4)',
                  transition: 'color 200ms ease',
                }}
              >
                {label}
                {index < STEP_LABELS.length - 1 && (
                  <span style={{ color: 'var(--c-ink-4)', margin: '0 6px' }}>/</span>
                )}
              </li>
            );
          })}
        </ol>
      </nav>

      {/* Saving indicator */}
      {isSaving && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 12,
            color: 'var(--c-ink-3)',
          }}
        >
          <Loader2 className="size-3 animate-spin" aria-hidden="true" />
          Saving...
        </div>
      )}
      {conflict && (
        <div role="alert" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--c-claret)' }}>
          <span>{saveError}</span>
          <Button type="button" variant="secondary" size="sm" className="max-md:min-h-11" onClick={reloadDraft}>
            Load the newer one
          </Button>
        </div>
      )}
      {saveError && !conflict && !isSaving && (
        <div role="alert" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--c-claret)' }}>
          <span>Your latest changes are not saved. {saveError}</span>
          <Button type="button" variant="secondary" size="sm" className="max-md:min-h-11" onClick={() => void save(buildDraftState())}>
            Save again
          </Button>
        </div>
      )}

      {/* Steps slide in from the side: clipped, so the page itself never scrolls sideways. */}
      <div className="-mx-2 overflow-x-clip px-2" style={{ minHeight: 320, position: 'relative' }}>
        <AnimatePresence mode="wait" custom={direction}>
          <motion.div
            key={currentStep}
            custom={direction}
            initial="initial"
            animate="animate"
            exit="exit"
            variants={STEP_ANIMATION}
            transition={STEP_ANIMATION.transition}
          >
            {currentStep === 0 && (
              <BriefStep
                form={form as unknown as import('react-hook-form').UseFormReturn<import('react-hook-form').FieldValues>}
                onContentTypeChange={handleContentTypeChange}
                onImportArtwork={handleImportArtwork}
                artworkState={artworkState}
                canReplaceWithArtwork={Boolean(artworkReplacement)}
                onUseArtwork={handleUseArtwork}
              />
            )}
            {currentStep === 1 && (
              <MediaStep
                contentId={draftId}
                selectedMediaIds={selectedMediaIds}
                onMediaChange={setSelectedMediaIds}
                accountId={accountId}
                campaignName={form.getValues('title')}
                libraryItems={libraryItems}
                onLibraryItemsChange={setLibraryItems}
                platforms={form.getValues('platforms') ?? []}
              />
            )}
            {currentStep === 2 && (
              <ScheduleStep
                contentId={draftId}
                contentBrief={form.getValues() as unknown as ContentBrief}
                publishMode={
                  watchedContentType === 'instant_post'
                    ? watchedPublishMode
                    : 'schedule'
                }
                selectedSlots={selectedSlots}
                onPublishModeChange={(mode) => {
                  form.setValue('publishMode', mode);
                  if (mode === 'now') {
                    setSelectedSlots([]);
                    form.setValue('scheduledFor', undefined);
                  }
                }}
                onSlotsChange={setSelectedSlots}
                weeklySeed={weeklySeed}
                onWeeklySeed={setWeeklySeed}
                accountId={accountId}
              />
            )}
            {currentStep === 3 && (
              <GenerateStep
                contentId={draftId}
                contentBrief={form.getValues() as unknown as ContentBrief}
                selectedSlots={selectedSlots}
                generatedSlotCopies={generatedSlotCopies}
                onSlotCopiesChange={setGeneratedSlotCopies}
                selectedMediaIds={selectedMediaIds}
                publishMode={watchedContentType === 'instant_post' ? watchedPublishMode : 'schedule'}
                accountId={accountId}
                libraryItems={libraryItems}
                isLibraryLoading={isLibraryLoading}
                onLibraryUpdate={setLibraryItems}
                bannerDefaults={bannerDefaults}
                isContextStale={isGenerationContextStale(lastGenerationContext, selectedMediaIds, selectedSlots)}
                onGeneratedWithContext={(ctx: GenerationBatchContext) => setLastGenerationContext(ctx)}
                onSaveDraft={async () => {
                  if (!draftId) return;
                  const result = await save(buildDraftState());
                  if (result.error) {
                    toast.error('Failed to save draft', { description: result.error });
                  } else {
                    finishedRef.current = true;
                    toast.success('Draft saved', { description: 'You will find it in Drafts, in the planner.' });
                    (onDraftSaved ?? onClose)();
                  }
                }}
                onScheduleAll={async () => {
                  if (!draftId) return;
                  const readySlotCopies = approvedSlotCopies(null);
                  if (!readySlotCopies.length) return;
                  // Saved first: a draft changed somewhere else is not scheduled.
                  if ((await save(buildDraftState()))?.conflict) return;
                  finishedRef.current = true;
                  const result = await createScheduledBatch({
                    draftContentId: draftId,
                    contentType: form.getValues('contentType') as ContentType,
                    brief: form.getValues() as unknown as Record<string, unknown>,
                    selectedMediaIds,
                    slotCopies: readySlotCopies,
                    platforms: (form.getValues('platforms') as MetaPlatform[]),
                    mode: 'schedule',
                  }).catch((error: unknown) => {
                    unstable_rethrow(error);
                    reportBrowserError(error);
                    return { error: 'We could not reach the server. Check the planner before trying again.', partial: false };
                  });
                  if (result.error) {
                    toast.error('Failed to schedule', { description: result.error });
                    // Some posts were made: this batch must not be offered again.
                    if (result.partial) {
                      onClose();
                      return;
                    }
                    finishedRef.current = false;
                    void save(buildDraftState());
                  } else {
                    toast.success(`${readySlotCopies.length} post${readySlotCopies.length === 1 ? '' : 's'} scheduled`);
                    if ('notice' in result && result.notice) toast.info(result.notice);
                    onClose();
                  }
                }}
                onQueueAll={async () => {
                  if (!draftId) return;
                  const readySlotCopies = approvedSlotCopies(new Date().toISOString());
                  if (!readySlotCopies.length) return;
                  // Saved first: a draft changed somewhere else is not scheduled.
                  if ((await save(buildDraftState()))?.conflict) return;
                  finishedRef.current = true;
                  const result = await createScheduledBatch({
                    draftContentId: draftId,
                    contentType: form.getValues('contentType') as ContentType,
                    brief: form.getValues() as unknown as Record<string, unknown>,
                    selectedMediaIds,
                    slotCopies: readySlotCopies,
                    platforms: (form.getValues('platforms') as MetaPlatform[]),
                    mode: 'queue_now',
                  }).catch((error: unknown) => {
                    unstable_rethrow(error);
                    reportBrowserError(error);
                    return { error: 'We could not reach the server. Check the planner before trying again.', partial: false };
                  });
                  if (result.error) {
                    toast.error('Failed to queue', { description: result.error });
                    // Some posts were made: this batch must not be offered again.
                    if (result.partial) {
                      onClose();
                      return;
                    }
                    finishedRef.current = false;
                    void save(buildDraftState());
                  } else {
                    toast.success('Content queued for publishing');
                    if ('notice' in result && result.notice) toast.info(result.notice);
                    onClose();
                  }
                }}
                isSubmitting={isSubmitting}
              />
            )}
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Navigation buttons — sticky on mobile for reachability */}
      <div
        // Above the 44px phone navigation, which shows below the sm breakpoint.
        className="sticky bottom-[44px] z-10 -mx-4 px-4 sm:static sm:mx-0 sm:px-0"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderTop: '1px solid var(--c-line)',
          paddingTop: 16,
          paddingBottom: 16,
          backgroundColor: 'var(--c-card)',
        }}
      >
        <Button
          type="button"
          variant="ghost"
          onClick={currentStep === 0 ? onClose : goBack}
          className="max-md:min-h-11"
          disabled={isCreatingDraft || isAdvancing}
        >
          <ChevronLeft className="size-4 mr-1" aria-hidden="true" />
          {currentStep === 0 ? 'Cancel' : 'Back'}
        </Button>

        {currentStep < STEP_LABELS.length - 1 ? (
          <Button
            type="button"
            variant="amber"
            onClick={goNext}
            className="max-md:min-h-11"
            disabled={isCreatingDraft || isAdvancing}
          >
            {isCreatingDraft ? (
              <Loader2 className="size-4 mr-1 animate-spin" aria-hidden="true" />
            ) : null}
            Next
          </Button>
        ) : null}
      </div>
      {confirmDialog}
    </div>
  );
}
