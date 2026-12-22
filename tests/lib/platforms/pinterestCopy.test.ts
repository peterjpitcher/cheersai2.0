import { beforeEach, describe, expect, it, vi } from 'vitest';

import { keepPinFields } from '@/lib/ai/platform-copy';
import { buildPinterestSystemPrompt, tidyPinterestCopy } from '@/lib/ai/pinterest-copy';
import { toBrandProfile, writeCopy, type WriteCopyInput } from '@/lib/ai/write-copy';
import { composePublishBody, needsCopy } from '@/lib/publishing/compose-body';
import type { PlatformCopy } from '@/types/content';

const meta = vi.hoisted(() => vi.fn());
const pinterest = vi.hoisted(() => vi.fn());

vi.mock('@/lib/ai/generate', () => ({ generatePlatformCopy: meta, AI_OWNER_MESSAGES: {} }));
vi.mock('@/lib/ai/pinterest-copy', async (original) => ({
  ...(await original<typeof import('@/lib/ai/pinterest-copy')>()),
  generatePinterestCopy: pinterest,
}));

beforeEach(() => {
  vi.clearAllMocks();
  pinterest.mockResolvedValue({ copy: { title: 'New website', body: 'We launched.', hashtags: null }, warnings: [] });
  meta.mockResolvedValue({
    facebook: { body: 'Our new website is live.', cta_text: null, hashtags: null },
    instagram: { body: '', hashtags: null, link_in_bio_line: null },
  });
});

const write = (platforms: string[]) =>
  writeCopy({
    brief: {
      contentType: 'instant_post',
      title: 'New website',
      prompt: 'We launched our new website.',
      platforms,
      tone: 'professional',
      publishMode: 'now',
      proofPoints: [],
    } as unknown as WriteCopyInput['brief'],
    brand: toBrandProfile(null),
    accountId: 'account-1',
    scheduledAt: '2099-01-05T11:00:00Z',
  });

describe('writing copy for a pin', () => {
  it('leaves the Meta call exactly as it was, and adds the pin copy', async () => {
    await write(['facebook']);
    const without = meta.mock.calls.map(([request]) => request);
    expect(pinterest).not.toHaveBeenCalled();
    meta.mockClear();

    const result = await write(['facebook', 'pinterest']);

    expect(meta.mock.calls.map(([request]) => request)).toEqual(without);
    expect(result.processed.copy.pinterest?.title).toBe('New website');
  });

  it('makes only the pin call for a Pinterest only post', async () => {
    const result = await write(['pinterest']);

    expect(meta).not.toHaveBeenCalled();
    expect(result.processed.copy.pinterest?.body).toBe('We launched.');
  });

  it('asks for no pub wording from a business that is not hospitality', () => {
    const prompt = buildPinterestSystemPrompt({ ...toBrandProfile(null), businessType: 'Web design agency' });

    expect(prompt).toContain('not a pub, bar or restaurant');
    expect(prompt).toContain('British English');
    expect(prompt).toContain('under 500');
  });

  it('cuts a long title to 100, moves hashtags out and keeps three at most', () => {
    const { copy, warnings } = tidyPinterestCopy(
      { title: 'word '.repeat(40), body: 'Autumn menu. #Autumn', hashtags: ['#Menu', '#Food', '#Pub', '#Sunday'] },
      toBrandProfile(null),
    );

    expect(copy.title.length).toBeLessThanOrEqual(100);
    expect(copy.body).toBe('Autumn menu.');
    expect(copy.hashtags).toHaveLength(3);
    expect(warnings).toEqual([]);
  });

  it('warns when the description is too long', () => {
    const { warnings } = tidyPinterestCopy({ title: 'T', body: 'a'.repeat(801), hashtags: null }, toBrandProfile(null));
    expect(warnings).toHaveLength(1);
  });
});

describe('a pin in the publish body', () => {
  const copy: PlatformCopy = {
    facebook: { body: '' },
    instagram: { body: '' },
    pinterest: { body: 'Autumn menu.', hashtags: ['#Menu'], link: 'https://example.test', boardId: '1', altText: 'A plate' },
  };

  it('is the description and hashtags, with the link kept apart', () => {
    expect(composePublishBody('pinterest', copy.pinterest!, { contentType: 'instant_post' })).toBe('Autumn menu.\n\n#Menu');
  });

  it('carries no web address, even when the post has a Facebook link', () => {
    const body = composePublishBody('pinterest', copy.pinterest!, {
      contentType: 'instant_post',
      ctaLinks: { facebook: 'https://example.test/book' },
    });

    expect(body).not.toContain('http');
  });

  it('needs words', () => {
    expect(needsCopy('pinterest', undefined)).toBe(true);
    expect(needsCopy('pinterest', { body: ' ', hashtags: ['#Menu'] })).toBe(true);
    expect(needsCopy('pinterest', copy.pinterest)).toBe(false);
  });

  it('keeps the chosen link, board and alt text when the words are rewritten', () => {
    const next = { ...copy, pinterest: { body: 'New words.', title: 'New' } };

    expect(keepPinFields(copy, next).pinterest).toEqual({
      body: 'New words.',
      title: 'New',
      link: 'https://example.test',
      boardId: '1',
      altText: 'A plate',
    });
  });
});
