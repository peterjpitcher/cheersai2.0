import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../../helpers/filtering-db';

const context = vi.hoisted(() => ({ requireAuthContext: vi.fn() }));
vi.mock('@/lib/auth/server', () => context);

import { listMediaPage, type MediaFilter } from '@/lib/library/data';

const storage = {
  from: () => ({
    createSignedUrls: async (paths: string[]) => ({
      data: paths.map((path) => ({ path, signedUrl: `signed:${path}`, error: null })),
      error: null,
    }),
  }),
};

function picture(index: number, over: Row = {}): Row {
  // Groups of four share a timestamp, as pictures imported together do.
  const uploaded = new Date(Date.UTC(2026, 0, 1, 0, Math.floor(index / 4))).toISOString();
  return {
    id: `p${String(index).padStart(3, '0')}`,
    account_id: 'brand-1',
    file_name: `picture ${index}.jpg`,
    media_type: 'image',
    tags: [],
    uploaded_at: uploaded,
    size_bytes: 1,
    storage_path: `brand-1/p${index}/a.jpg`,
    processed_status: 'ready',
    processed_at: uploaded,
    derived_variants: {},
    aspect_class: 'square',
    hidden_at: null,
    ...over,
  };
}

function library(rows: Row[]) {
  const db = filteringDb({ media_assets: rows });
  context.requireAuthContext.mockResolvedValue({ supabase: { ...db.client, storage }, accountId: 'brand-1' });
  return db;
}

async function walk(filter?: MediaFilter) {
  const ids: string[] = [];
  let cursor = null;
  let total = 0;
  do {
    const page: Awaited<ReturnType<typeof listMediaPage>> = await listMediaPage({ filter, cursor, limit: 60 });
    ids.push(...page.items.map((item) => item.id));
    total = page.total;
    cursor = page.nextCursor;
  } while (cursor);
  return { ids, total };
}

describe('a large library', () => {
  beforeEach(() => vi.clearAllMocks());

  it('can be read to the end, every picture once, with a true count', async () => {
    library([
      ...Array.from({ length: 500 }, (_, index) => picture(index)),
      picture(900, { account_id: 'brand-2' }),
      picture(901, { hidden_at: '2026-01-02T00:00:00.000Z' }),
    ]);

    const { ids, total } = await walk();

    expect(total).toBe(500);
    expect(ids).toHaveLength(500);
    expect(new Set(ids).size).toBe(500);
  });

  it('finds an old picture by tag, however the tag was stored', async () => {
    library([
      picture(0, { tags: ['#Roast'] }),
      ...Array.from({ length: 200 }, (_, index) => picture(index + 1, { tags: ['quiz'] })),
    ]);

    const page = await listMediaPage({ filter: { tags: ['roast'] } });

    expect(page.items.map((item) => item.id)).toEqual(['p000']);
    expect(page.total).toBe(1);
    expect(page.availableTags).toEqual(['quiz', 'roast']);
  });

  it('filters by type before cutting the page', async () => {
    library([
      picture(0, { media_type: 'video' }),
      ...Array.from({ length: 200 }, (_, index) => picture(index + 1)),
    ]);

    const page = await listMediaPage({ filter: { type: 'video' } });

    expect(page.items.map((item) => item.id)).toEqual(['p000']);
    expect(page.total).toBe(1);
  });

  it('reports a failed read instead of an empty library', async () => {
    const db = library([picture(0)]);
    db.fail({ table: 'media_assets', operation: 'select', times: 5 });

    await expect(listMediaPage({})).rejects.toThrow();
  });
});

describe('what an ad picker asks for', () => {
  beforeEach(() => vi.clearAllMocks());

  it('leaves out an excluded tag and, when asked, every shape but square', async () => {
    library([
      picture(1),
      picture(2, { tags: ['Tournament'] }),
      picture(3, { aspect_class: 'story' }),
    ]);

    expect((await walk({ type: 'image', excludeTags: ['Tournament'] })).ids.sort()).toEqual(['p001', 'p003']);
    expect((await walk({ type: 'image', excludeTags: ['Tournament'], shape: 'square' })).ids).toEqual(['p001']);
  });
});
