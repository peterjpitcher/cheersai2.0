/**
 * Content domain types — maps to content_items table and related enums.
 * Database columns are snake_case; TypeScript properties are camelCase.
 * Always use fromDb<T>() when converting raw DB rows.
 */

import type { SlotJob } from '@/lib/ai/slot-jobs';
import type { MetaPlatform, Platform } from '@/lib/platforms/registry';

export type ContentType = 'instant_post' | 'story' | 'event' | 'promotion' | 'weekly_recurring';

export type ContentStatus = 'draft' | 'review' | 'approved' | 'scheduled' | 'queued' | 'publishing' | 'published' | 'posted' | 'failed';

export type { MetaPlatform, Platform };

export type PlatformCtaLinks = Partial<Record<MetaPlatform, string | null>>;

export interface ContentItem {
  id: string;
  accountId: string;
  contentType: ContentType;
  status: ContentStatus;
  title: string | null;
  bodyDraft: Record<string, unknown> | null;
  campaignName: string | null;
  /** First line of the saved caption. Set by the planner's reads only. */
  preview?: string | null;
  /** What the owner called the post in the wizard, for posts with no campaign or caption. */
  briefTitle?: string | null;
  scheduledAt: Date | null;
  eventDate: string | null;       // ISO date string (date only)
  eventEndDate: string | null;    // ISO date string (date only)
  couponCode: string | null;
  recurringDayOfWeek: number | null;
  autoConfirm: boolean;
  aiGenerationParams: Record<string, unknown> | null;
  thumbnailUrl: string | null;
  placement: 'feed' | 'story' | null;
  /**
   * The mappers still drop a stored LinkedIn or Pinterest value until it can be
   * created and published, so narrow with isMetaPlatform before Meta only code.
   */
  platform?: Platform | null;
  /**
   * Set only on a planner tile that stands for a Google post (not a content
   * item): the gbp_posts id. See src/lib/google-posts/tile.ts.
   */
  googlePostId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ContentItemVersion {
  id: string;
  contentItemId: string;
  accountId: string;
  versionNumber: number;
  snapshot: Record<string, unknown>;
  createdAt: Date;
}

/** AI-generated platform-specific copy */
export interface PlatformCopy {
  facebook: { body: string; ctaText?: string; hashtags?: string[]; publishBodyOverride?: string };
  /** Present only when the post is also going to the brand's LinkedIn page. */
  linkedin?: { body: string; hashtags?: string[]; publishBodyOverride?: string };
  /** Present only when the post is also going to the brand's Pinterest account. `body` is the pin description. */
  pinterest?: {
    body: string;
    hashtags?: string[];
    publishBodyOverride?: string;
    title?: string;
    /** Destination link. Left out means the post's link or the brand's website. */
    link?: string;
    /** Left out means the connection's default board. */
    boardId?: string;
    altText?: string;
  };
  instagram: { body: string; hashtags?: string[]; linkInBioLine?: string; publishBodyOverride?: string };
}

/** A single time slot selected by the user in the multi-date schedule step */
export interface ScheduleSlot {
  key: string;
  date: string;           // YYYY-MM-DD in Europe/London
  time: string;           // HH:mm in Europe/London
  label?: string;
  source: 'suggestion' | 'manual' | 'migrated';
  suggestionId?: string;
}

/** AI-generated copy for a single schedule slot (one per slot in the wizard) */
export interface SlotGeneratedCopy {
  slotKey: string;
  scheduledAt: string | null;  // ISO timestamp, null only for "post now"
  label?: string;
  copy: PlatformCopy | null;
  warnings?: string[];
  error?: string;
  status: 'pending' | 'generating' | 'ready' | 'failed';
  /** Whether the user has reviewed and approved this slot for scheduling */
  approved?: boolean;
  /** Media attached to this slot (defaults to the wizard-level selection) */
  mediaIds?: string[];
  /**
   * Free-text image overlay ("banner") label the user optionally types at
   * approval. Blank/undefined = no overlay (opt-in). Persisted per post via
   * createScheduledBatch. Stories never carry an overlay.
   */
  bannerTextOverride?: string;
  /** Event campaigns: the job this slot's copy was written for, shown above it (B3). */
  job?: SlotJob;
  /** The brief and wizard pictures the copy was written from, to spot when it is out of date. */
  /** Set while the date is a story: its approval is automatic and it needs no words. */
  storyOnly?: boolean;
  basis?: { brief: string; media: string };
  /** The words before the last rewrite, so they can be put back. */
  undo?: { copy: PlatformCopy; basis?: { brief: string; media: string } };
}

/** Context snapshot used to detect stale generation when slots or media change */
export interface GenerationBatchContext {
  mediaIds: string[];
  slots: Array<{ key: string; date: string; time: string; label?: string }>;
}

/** Draft state persisted in content_items.body_draft (D-03) */
export interface DraftState {
  step: number;
  contentType: ContentType;
  brief: Record<string, unknown>;
  selectedMediaIds?: string[];
  // Multi-slot (canonical)
  selectedSlots?: ScheduleSlot[];
  generatedSlotCopies?: SlotGeneratedCopy[];
  lastGenerationContext?: GenerationBatchContext;
  /** The weekly day, time and end date the dates were last seeded from. */
  weeklySeed?: string;
  /** Changes on every save, so one tab never saves over another's work unseen. */
  revision?: string;
  // Legacy single-slot (kept for backwards compat on draft resume)
  scheduledAt?: string;
  generatedCopy?: PlatformCopy;
}
