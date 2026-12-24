import type { GenerationBatchContext, ScheduleSlot, SlotGeneratedCopy } from '@/types/content';

/**
 * Key of the stand-in slot the Generate step makes for "Post Now". It is never
 * one of the wizard's selected slots, and its time is only the clock at the
 * moment the step opened.
 */
export const POST_NOW_SLOT_KEY = 'now';

function slotSignature(slots: GenerationBatchContext['slots']): string {
  return JSON.stringify(
    slots
      .filter((slot) => slot.key !== POST_NOW_SLOT_KEY)
      .map((slot) => `${slot.key}:${slot.date}:${slot.time}:${slot.label ?? ''}`)
      .sort(),
  );
}

/** True when the media or schedule has changed since the copy was written. */
export function isGenerationContextStale(
  context: GenerationBatchContext | null,
  selectedMediaIds: string[],
  selectedSlots: ScheduleSlot[],
): boolean {
  if (context === null) return false;
  return (
    JSON.stringify([...context.mediaIds].sort()) !== JSON.stringify([...selectedMediaIds].sort()) ||
    slotSignature(context.slots) !== slotSignature(selectedSlots)
  );
}

/** The brief fields that shape the words or the link a post carries. */
const COPY_FIELDS = [
  'contentType', 'title', 'prompt', 'platforms', 'tone', 'lengthPreference', 'includeHashtags', 'includeEmojis',
  'ctaStyle', 'proofPoints', 'ctaLinks', 'ctaLabel', 'eventName', 'eventDate', 'eventTime', 'eventEndDate',
  'eventEndTime', 'venue', 'facts', 'offerSummary', 'couponCode', 'startDate',
] as const;

/** Blank and missing read the same, so a reopened draft is not flagged for nothing. */
function normalise(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return value.trim() || undefined;
  if (Array.isArray(value)) {
    const items = value.map(normalise).filter((item) => item !== undefined);
    return items.length ? items : undefined;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => [key, normalise(item)] as const)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  return value;
}

/** A short, stable fingerprint (djb2): only ever compared with another. */
function fingerprint(value: unknown): string {
  const text = JSON.stringify(value) ?? '';
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${text.length}:${hash.toString(36)}`;
}

/** What a post was written from: the brief, and the pictures chosen for the whole run. */
export function generationBasis(brief: unknown, selectedMediaIds: string[]): NonNullable<SlotGeneratedCopy['basis']> {
  const source = (brief ?? {}) as Record<string, unknown>;
  const fields = COPY_FIELDS.map((field) => {
    // A weekly run's last date only changes which posts there are.
    const value = field === 'platforms' && Array.isArray(source[field]) ? [...(source[field] as string[])].sort() : source[field];
    return normalise(value) ?? null;
  });
  const offerEnd = source.contentType === 'promotion' ? (normalise(source.endDate) ?? null) : null;
  return { brief: fingerprint([...fields, offerEnd]), media: fingerprint([...selectedMediaIds].sort()) };
}

/**
 * Whether a written post no longer matches the brief or pictures. A post saved
 * before this was recorded falls back to the whole-run check.
 */
export function isCopyOutOfDate(
  card: SlotGeneratedCopy,
  current: NonNullable<SlotGeneratedCopy['basis']>,
  wholeRunStale: boolean,
): boolean {
  if (card.status !== 'ready' || !card.copy) return false;
  if (!card.basis) return wholeRunStale;
  // A post with pictures of its own does not use the run's.
  return card.basis.brief !== current.brief || (card.mediaIds === undefined && card.basis.media !== current.media);
}
