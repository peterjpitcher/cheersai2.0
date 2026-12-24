import { describe, expect, it, vi } from 'vitest';

const parse = vi.hoisted(() => vi.fn(async (_body: unknown, options: { signal: AbortSignal }) => {
  if (options.signal.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' });
  return { choices: [{ message: { parsed: {} } }] };
}));
vi.mock('@/lib/ai/client', () => ({ getOpenAIClient: () => ({ chat: { completions: { parse } } }) }));

import { generatePlatformCopy } from '@/lib/ai/generate';

describe('a model call', () => {
  it('stops when the request it serves has been abandoned', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(generatePlatformCopy({ systemPrompt: 's', userPrompt: 'u', temperature: 0.5, signal: controller.signal })).rejects.toThrow();
  });
});
