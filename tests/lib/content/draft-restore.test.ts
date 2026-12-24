import { describe, expect, it } from 'vitest';

import { restoreDraft } from '@/lib/content/draft-restore';

const brief = { contentType: 'event', title: 'Quiz night' };

describe('restoreDraft', () => {
  it('resumes a saved state, and never leaves a slot spinning', () => {
    const restored = restoreDraft({
      aiGenerationParams: null,
      bodyDraft: {
        step: 3,
        contentType: 'event',
        brief,
        generatedSlotCopies: [
          { slotKey: 'a', scheduledAt: null, copy: null, status: 'generating', approved: true },
          { slotKey: 'b', scheduledAt: null, copy: { facebook: { body: 'Words' } }, status: 'generating' },
        ],
      },
    });

    expect(restored?.step).toBe(3);
    expect(restored?.generatedSlotCopies?.map((slot) => [slot.status, slot.approved])).toEqual([
      ['pending', false],
      ['ready', false],
    ]);
  });

  it('reads a draft that holds only the brief', () => {
    expect(restoreDraft({ bodyDraft: brief, aiGenerationParams: null })).toMatchObject({ step: 0, brief });
  });

  it('rebuilds from the generation record when only the copy was kept', () => {
    const item = { bodyDraft: { facebook: { body: 'Words' } }, aiGenerationParams: { brief } };
    expect(restoreDraft(item)).toMatchObject({ step: 0, brief });
  });

  it('says it cannot when there is nothing to rebuild from', () => {
    expect(restoreDraft({ bodyDraft: null, aiGenerationParams: null })).toBeNull();
  });
});
