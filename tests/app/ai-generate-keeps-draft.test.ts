import { describe, expect, it, vi } from 'vitest';

import type { ContentBrief } from '@/features/create/schemas/content-schemas';

/** Writing copy must not replace what the wizard has saved on the draft. */

const updates = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock('@/lib/auth/rate-limit', () => ({ consumeAuthRateLimit: async () => ({ status: 'allowed' }) }));
vi.mock('@/lib/ai/generate', () => ({
  AI_OWNER_MESSAGES: { empty: 'empty', timeout: 'timeout' },
  generatePlatformCopy: async () => ({
    facebook: { body: 'Two rounds of 70s disco and Jo on the mic.', cta_text: 'Book now', hashtags: [] },
    instagram: { body: 'Two rounds of 70s disco and Jo on the mic.', hashtags: [], link_in_bio_line: 'Link in bio.' },
  }),
}));

vi.mock('@/lib/billing/entitlement-server', () => {
  const chain: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'in']) chain[method] = () => chain;
  chain.update = (values: Record<string, unknown>) => (updates.push(values), chain);
  chain.maybeSingle = async () => ({ data: null, error: null });
  chain.then = (resolve: (value: unknown) => void) => resolve({ data: null, error: null });
  return { requireEntitledContext: async () => ({ supabase: { from: () => chain }, accountId: 'account-1' }) };
});

import { generateContent } from '@/app/actions/ai-generate';

describe('generateContent', () => {
  it('records the generation without writing over the saved draft', async () => {
    const brief = { contentType: 'instant_post', title: 'Disco', platforms: ['facebook'], publishMode: 'now' } as unknown as ContentBrief;

    expect((await generateContent('content-1', brief)).error).toBeUndefined();

    expect(updates.length).toBeGreaterThan(0);
    expect(updates.filter((values) => 'body_draft' in values)).toEqual([]);
  });
});
