import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';

import { loadBrandProfile } from '@/lib/ai/write-copy';

const db = (result: { data: unknown; error: unknown }): SupabaseClient => {
  const builder = { select: () => builder, eq: () => builder, maybeSingle: async () => result };
  return { from: () => builder } as unknown as SupabaseClient;
};

describe('loadBrandProfile', () => {
  it('refuses to write without the brand voice when it cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(loadBrandProfile(db({ data: null, error: { message: 'connection reset' } }), 'a1')).rejects.toMatchObject({ name: 'ReadError' });
  });

  it('uses the defaults for a brand that has not set one', async () => {
    await expect(loadBrandProfile(db({ data: null, error: null }), 'a1')).resolves.toMatchObject({ toneFormal: 0.5, keyPhrases: [] });
  });
});
