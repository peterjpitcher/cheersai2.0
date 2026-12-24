/**
 * Reading a saved wizard draft back. Older rows hold only the brief, or only
 * the last written copy, so the brief is also taken from the generation record.
 */

import type { ContentItem, DraftState, SlotGeneratedCopy } from '@/types/content';

/** A slot saved while it was being written would otherwise spin for ever. */
function settle(slot: SlotGeneratedCopy): SlotGeneratedCopy {
  if (slot.status !== 'generating') return slot;
  // Words already there are unchanged, so an approval of them still stands.
  return { ...slot, status: slot.copy ? 'ready' : 'pending', approved: Boolean(slot.copy && slot.approved), error: undefined };
}

function asBrief(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && typeof (value as { contentType?: unknown }).contentType === 'string'
    ? (value as Record<string, unknown>)
    : null;
}

/** The state to resume from, or null when there is nothing to rebuild it with. */
export function restoreDraft(item: Pick<ContentItem, 'bodyDraft' | 'aiGenerationParams'>): DraftState | null {
  const saved = item.bodyDraft as Partial<DraftState> | null;
  if (saved?.brief) {
    return {
      ...(saved as DraftState),
      step: Math.min(Math.max(saved.step ?? 0, 0), 3),
      generatedSlotCopies: saved.generatedSlotCopies?.map(settle),
    };
  }

  const brief = asBrief(saved) ?? asBrief(item.aiGenerationParams?.brief);
  if (!brief) return null;
  return { step: 0, contentType: brief.contentType as DraftState['contentType'], brief };
}
