import { describe, expect, it } from 'vitest';

import { restoreDraft } from '@/lib/content/draft-restore';

const brief = { contentType: 'instant_post', title: 'Quiz', platforms: ['facebook'] };
const card = { slotKey: 'a', status: 'ready', copy: { facebook: { body: 'Words.' } } };
const restored = (extra: Record<string, unknown>) =>
  restoreDraft({ bodyDraft: { step: 3, brief, generatedSlotCopies: [card], ...extra }, aiGenerationParams: null } as never)
    ?.generatedSlotCopies?.[0];

describe('reopening a draft written before its source was recorded', () => {
  it('takes the saved brief as what the words were written from', () => {
    expect(restored({})?.basis?.brief).toEqual(expect.any(String));
  });

  it('leaves it unrecorded when the pictures had already changed', () => {
    const card = restored({ selectedMediaIds: ['new'], lastGenerationContext: { mediaIds: ['old'], slots: [] } });

    expect(card?.basis).toBeUndefined();
  });
});
