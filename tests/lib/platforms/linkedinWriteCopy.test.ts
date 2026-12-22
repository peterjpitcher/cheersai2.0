import { beforeEach, describe, expect, it, vi } from 'vitest';

import { toBrandProfile, writeCopy, type WriteCopyInput } from '@/lib/ai/write-copy';

const meta = vi.hoisted(() => vi.fn());
const linkedIn = vi.hoisted(() => vi.fn(async () => ({ copy: { body: 'We launched.', hashtags: null }, warnings: [] })));

vi.mock('@/lib/ai/generate', () => ({ generatePlatformCopy: meta, AI_OWNER_MESSAGES: {} }));
vi.mock('@/lib/ai/linkedin-copy', () => ({ generateLinkedInCopy: linkedIn }));

beforeEach(() => vi.clearAllMocks());

describe('writing copy for a LinkedIn only post', () => {
  it('makes only the LinkedIn call', async () => {
    const brief = {
      contentType: 'instant_post',
      title: 'New website',
      prompt: 'We launched our new website.',
      platforms: ['linkedin'],
      tone: 'professional',
      publishMode: 'now',
      proofPoints: [],
    } as unknown as WriteCopyInput['brief'];

    const result = await writeCopy({ brief, brand: toBrandProfile(null), accountId: 'account-1' });

    expect(meta).not.toHaveBeenCalled();
    expect(linkedIn).toHaveBeenCalledTimes(1);
    expect(result.processed.copy.linkedin?.body).toBe('We launched.');
  });
});
