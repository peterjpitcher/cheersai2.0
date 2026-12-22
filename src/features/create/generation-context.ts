import type { GenerationBatchContext, ScheduleSlot } from '@/types/content';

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
