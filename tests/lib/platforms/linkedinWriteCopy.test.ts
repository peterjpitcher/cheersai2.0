import { beforeEach, describe, expect, it, vi } from 'vitest';

import { toBrandProfile, writeCopy, type WriteCopyInput } from '@/lib/ai/write-copy';

const meta = vi.hoisted(() => vi.fn());
const linkedIn = vi.hoisted(() => vi.fn(async () => ({ copy: { body: 'We launched.', hashtags: null }, warnings: [] })));

vi.mock('@/lib/ai/generate', () => ({ generatePlatformCopy: meta, AI_OWNER_MESSAGES: {} }));
vi.mock('@/lib/ai/linkedin-copy', () => ({ generateLinkedInCopy: linkedIn }));

beforeEach(() => vi.clearAllMocks());

const briefFor = (platforms: string[]) =>
  ({
    contentType: 'instant_post',
    title: 'New website',
    prompt: 'We launched our new website.',
    platforms,
    tone: 'professional',
    publishMode: 'now',
    proofPoints: [],
  }) as unknown as WriteCopyInput['brief'];

const write = (platforms: string[]) =>
  writeCopy({ brief: briefFor(platforms), brand: toBrandProfile(null), accountId: 'account-1', scheduledAt: '2099-01-05T11:00:00Z' });

describe('writing copy for Facebook and LinkedIn together', () => {
  beforeEach(() => {
    meta.mockResolvedValue({
      facebook: { body: 'Our new website is live.', cta_text: null, hashtags: null },
      instagram: { body: '', hashtags: null, link_in_bio_line: null },
    });
  });

  it('gives the Meta call the same prompts as without LinkedIn, and adds LinkedIn copy', async () => {
    await write(['facebook']);
    const withoutLinkedIn = meta.mock.calls.map(([request]) => request);
    expect(linkedIn).not.toHaveBeenCalled();
    meta.mockClear();

    const result = await write(['facebook', 'linkedin']);

    expect(meta.mock.calls.map(([request]) => request)).toEqual(withoutLinkedIn);
    expect(result.processed.copy.facebook.body).toContain('website is live');
    expect(result.processed.copy.linkedin?.body).toBe('We launched.');
  });
});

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
