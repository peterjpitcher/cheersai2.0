import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ContentBrief } from '@/features/create/schemas/content-schemas';

/** A brand's daily writing allowance, the size of a brief, and rewriting the current words. */

const consume = vi.hoisted(() => vi.fn());
const model = vi.hoisted(() => vi.fn());

vi.mock('@/lib/auth/rate-limit', () => ({ consumeAuthRateLimit: consume }));
vi.mock('@/lib/ai/generate', () => ({ AI_OWNER_MESSAGES: { empty: 'empty', timeout: 'timeout' }, generatePlatformCopy: model }));
vi.mock('@/lib/billing/entitlement-server', () => {
  const chain: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'in', 'update']) chain[method] = () => chain;
  chain.maybeSingle = async () => ({ data: null, error: null });
  chain.then = (resolve: (value: unknown) => void) => resolve({ data: null, error: null });
  return { requireEntitledContext: async () => ({ supabase: { from: () => chain }, accountId: 'account-1' }) };
});

import { generateContent, regenerateWithModifier } from '@/app/actions/ai-generate';

const brief = { contentType: 'instant_post', title: 'Disco', platforms: ['facebook'], publishMode: 'now' } as unknown as ContentBrief;

beforeEach(() => {
  consume.mockReset();
  consume.mockResolvedValue({ status: 'allowed' });
  model.mockReset();
  model.mockResolvedValue({
    facebook: { body: 'Two rounds of 70s disco.', cta_text: '', hashtags: [] },
    instagram: { body: 'Two rounds of 70s disco.', hashtags: [], link_in_bio_line: '' },
  });
});

describe('writing a post', () => {
  it('counts each one against the brand', async () => {
    await generateContent('content-1', brief);

    expect(consume).toHaveBeenCalledWith('ai_post_generation', expect.objectContaining({ accountId: 'account-1' }));
  });

  it('writes nothing once the allowance is used', async () => {
    consume.mockResolvedValue({ status: 'limited', retryAfterSeconds: 7200 });

    const result = await generateContent('content-1', brief);

    expect(result.error).toContain('300 posts in 24 hours');
    expect(model).not.toHaveBeenCalled();
  });

  it('writes nothing when the allowance cannot be checked', async () => {
    consume.mockRejectedValue(new Error('database down'));

    const result = await generateContent('content-1', brief);

    expect(result.error).toContain('could not check');
    expect(model).not.toHaveBeenCalled();
  });

  it('refuses a brief that is too long for the model', async () => {
    const result = await generateContent('content-1', { ...brief, prompt: 'a'.repeat(12_001) } as ContentBrief);

    expect(result.error).toBe('The brief is too long. Keep it under 12000 characters.');
    expect(model).not.toHaveBeenCalled();
  });

  it('gives the model the current words when a change is asked for', async () => {
    await regenerateWithModifier('content-1', brief, 'Make it shorter.', { currentCopy: { facebook: 'My edited words about Jo.' } });

    expect(model.mock.calls[0]?.[0].userPrompt).toContain('My edited words about Jo.');
  });
});

describe('a long brief', () => {
  it('accepts one as long as the longest stored with a live post', async () => {
    expect((await generateContent('content-1', { ...brief, prompt: 'a'.repeat(8188) } as ContentBrief)).error).toBeUndefined();
  });
});

describe('when whoever asked has gone', () => {
  it('passes the signal on to the model call', async () => {
    const controller = new AbortController();

    await generateContent('content-1', brief, { signal: controller.signal });

    expect(model.mock.calls[0]?.[0].signal).toBe(controller.signal);
  });
});
