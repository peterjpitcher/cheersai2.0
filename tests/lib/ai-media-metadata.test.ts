import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { buildUserPrompt } from '@/lib/ai/prompts';
import { loadMediaMetadata } from '@/lib/ai/write-copy';
import type { ContentBrief } from '@/features/create/schemas/content-schemas';

/** The media_assets columns production has. Asking for any other is an error, as it is there. */
const COLUMNS = ['id', 'account_id', 'storage_path', 'file_name', 'media_type', 'mime_type', 'size_bytes', 'tags', 'uploaded_at', 'processed_status', 'processed_at', 'derived_variants', 'hidden_at', 'aspect_class'];

function mediaDb(rows: Record<string, unknown>[], failure?: string): SupabaseClient {
  const from = vi.fn(() => ({
    select: (columns: string) => {
      const unknown = columns.split(',').map((column) => column.trim()).find((column) => !COLUMNS.includes(column));
      const message = failure ?? (unknown ? `column media_assets.${unknown} does not exist` : null);
      const result = message ? { data: null, error: { message } } : { data: rows, error: null };
      return { in: () => ({ eq: () => Promise.resolve(result) }) };
    },
  }));
  return { from } as unknown as SupabaseClient;
}

describe('loadMediaMetadata', () => {
  it('tells the writer about the attached picture', async () => {
    const db = mediaDb([{ id: 'm1', file_name: 'roast.jpg', media_type: 'image', tags: ['roast'], aspect_class: 'story' }]);

    await expect(loadMediaMetadata(db, 'acc-1', ['m1'])).resolves.toEqual([
      { id: 'm1', fileName: 'roast.jpg', mediaType: 'image', tags: ['roast'], aspectClass: 'story' },
    ]);
  });

  it('puts what the picture is tagged with in front of the writer', async () => {
    const db = mediaDb([{ id: 'm1', file_name: 'img0042.jpg', media_type: 'image', tags: ['sunday roast'], aspect_class: 'square' }]);
    const brief = {
      contentType: 'instant_post',
      title: 'This weekend',
      platforms: ['facebook'],
      tone: 'friendly',
      lengthPreference: 'standard',
      ctaStyle: 'default',
      proofPoints: [],
      includeHashtags: true,
      includeEmojis: true,
    } as unknown as ContentBrief;

    const prompt = buildUserPrompt(brief, undefined, { media: await loadMediaMetadata(db, 'acc-1', ['m1']) });

    expect(prompt).toContain('sunday roast');
  });

  it('fails when the pictures cannot be read, rather than writing without them', async () => {
    await expect(loadMediaMetadata(mediaDb([], 'connection lost'), 'acc-1', ['m1'])).rejects.toThrow('connection lost');
  });
});
