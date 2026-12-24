import { beforeEach, describe, expect, it, vi } from 'vitest';

const cache = vi.hoisted(() => ({ entries: new Map<string, unknown>() }));
vi.mock('next/cache', () => ({
  // The data cache: the same key gives the stored answer.
  unstable_cache: (load: () => Promise<unknown>, keys: string[]) => async () => {
    const key = keys.join('|');
    if (!cache.entries.has(key)) cache.entries.set(key, await load());
    return cache.entries.get(key);
  },
}));

import { forgetSignedLinks, signMediaPaths } from '@/lib/library/sign';
import { loadMediaAssetSummary } from '@/lib/library/summary';

let signed = 0;
const createSignedUrls = vi.fn(async (paths: string[]) => ({
  data: paths.map((path) => ({ path, signedUrl: `https://files.example/${path}?token=${++signed}`, error: null })),
  error: null,
}));
const createSignedUrl = vi.fn(async (path: string) => ({
  data: { signedUrl: `https://files.example/${path}?token=${++signed}` },
  error: null,
}));
const row = {
  id: 'a1',
  file_name: 'roast.jpg',
  media_type: 'image',
  tags: [],
  uploaded_at: '2026-12-01T10:00:00.000Z',
  size_bytes: 1,
  storage_path: 'brand/a1/roast.jpg',
  processed_status: 'ready',
  processed_at: null,
  derived_variants: { story: 'derived/a1/story.jpg', thumb: 'derived/a1/thumb.jpg' },
  aspect_class: 'square',
};
const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: row, error: null }) };
const client = { from: () => chain, storage: { from: () => ({ createSignedUrls, createSignedUrl }) } } as never;

beforeEach(() => {
  cache.entries.clear();
  forgetSignedLinks();
  vi.clearAllMocks();
});

describe('picture links', () => {
  it('are signed in one request and include the small picture', async () => {
    const summary = await loadMediaAssetSummary(client, 'brand', 'a1');

    expect(summary?.thumbnailUrl).toContain('derived/a1/thumb.jpg');
    expect(summary?.storyPreviewUrl).toContain('derived/a1/story.jpg');
    expect(createSignedUrls).toHaveBeenCalledTimes(1);
    expect(createSignedUrl).not.toHaveBeenCalled();
  });

  it('are the same the next time, so the browser can keep the picture', async () => {
    const first = await loadMediaAssetSummary(client, 'brand', 'a1');
    const second = await loadMediaAssetSummary(client, 'brand', 'a1');

    expect(second?.previewUrl).toBe(first?.previewUrl);
    expect(second?.thumbnailUrl).toBe(first?.thumbnailUrl);
  });

  it('are the same for a picture in a different list', async () => {
    const alone = await signMediaPaths(client, ['derived/a1/thumb.jpg']);
    const inList = await signMediaPaths(client, ['derived/a1/thumb.jpg', 'derived/a2/thumb.jpg']);

    expect(inList.get('derived/a1/thumb.jpg')).toBe(alone.get('derived/a1/thumb.jpg'));
    expect(createSignedUrls.mock.calls[1]![0]).toEqual(['derived/a2/thumb.jpg']);
  });

  it('are the same on another server instance', async () => {
    const first = await loadMediaAssetSummary(client, 'brand', 'a1');
    forgetSignedLinks();
    const second = await loadMediaAssetSummary(client, 'brand', 'a1');

    expect(second?.previewUrl).toBe(first?.previewUrl);
  });

  it('are renewed well before they stop working', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 1, 0, 0) });
    const first = await loadMediaAssetSummary(client, 'brand', 'a1');
    vi.setSystemTime(Date.UTC(2026, 11, 1, 13, 0));
    const later = await loadMediaAssetSummary(client, 'brand', 'a1');
    vi.useRealTimers();

    expect(later?.previewUrl).not.toBe(first?.previewUrl);
    expect(createSignedUrls.mock.calls[0]).toEqual([expect.any(Array), 24 * 60 * 60]);
  });
});
