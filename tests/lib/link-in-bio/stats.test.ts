import { DateTime } from 'luxon';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
let tables: Record<string, Row[]> = {};
let failing: string | null = null;
let missingColumn = false;
/** Rows the database hands back per request, and in all. */
let perRequest = 1000;
let readable = Infinity;

vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => ({
    from: (table: string) => {
      const filters: Array<(row: Row) => boolean> = [];
      let columns = '';
      let from = 0;
      const run = () => {
        if (failing === table) return { data: null, count: null, error: { message: 'down' } };
        if (missingColumn && columns.includes('link_label')) return { data: null, error: { message: 'column link_label does not exist' } };
        const data = (tables[table] ?? []).filter((row) => filters.every((filter) => filter(row)));
        const to = Math.min(from + perRequest, readable);
        return { data: data.slice(from, to), count: data.length, error: null };
      };
      const builder = {
        select: (value: string) => { columns = value; return builder; },
        eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return builder; },
        gte: (column: string, value: string) => { filters.push((row) => String(row[column]) >= value); return builder; },
        order: () => builder,
        range: (start: number) => { from = start; return builder; },
        maybeSingle: async () => ({ data: run().data?.[0] ?? null, error: run().error }),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
      };
      return builder;
    },
  }),
}));

const { getLinkPageStats } = await import('@/lib/link-in-bio/stats');

const NOW = DateTime.fromISO('2026-12-24T12:00:00', { zone: 'Europe/London' });
const click = (type: string, label: string | null, at = '2026-12-20T10:00:00.000Z', profile = 'p1') =>
  ({ profile_id: profile, click_type: type, link_label: label, created_at: at });

beforeEach(() => {
  failing = null;
  missingColumn = false;
  perRequest = 1000;
  readable = Infinity;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  tables = {
    link_in_bio_profiles: [{ id: 'p1', account_id: 'a1' }],
    link_in_bio_page_views: [
      { profile_id: 'p1', created_at: '2026-11-27T00:00:00.000Z' },
      { profile_id: 'p1', created_at: '2026-11-26T23:59:00.000Z' },
      { profile_id: 'p2', created_at: '2026-12-20T00:00:00.000Z' },
    ],
    link_in_bio_clicks: [
      click('book', 'Book a table'),
      click('book', 'Book a table'),
      click('tile', 'Private hire'),
      click('book', 'Book a table', '2026-10-01T00:00:00.000Z'),
      click('book', 'Book a table', '2026-12-20T00:00:00.000Z', 'p2'),
    ],
  };
});

describe('public page numbers', () => {
  it("counts this brand's last 28 London days", async () => {
    await expect(getLinkPageStats('a1', NOW)).resolves.toEqual({
      status: 'ok',
      numbers: {
        views: 1,
        taps: 3,
        byKind: [{ label: 'Book a table', count: 2 }, { label: 'Quick links', count: 1 }],
        topLinks: [{ label: 'Book a table', count: 2 }, { label: 'Private hire', count: 1 }],
      },
    });
  });

  it('reads every tap when the database returns fewer rows than asked for', async () => {
    perRequest = 1;
    await expect(getLinkPageStats('a1', NOW)).resolves.toMatchObject({
      numbers: { taps: 3, topLinks: [{ label: 'Book a table', count: 2 }, { label: 'Private hire', count: 1 }] },
    });
  });

  it('shows true totals when not every tap can be read, and says the links are partial', async () => {
    readable = 1;
    await expect(getLinkPageStats('a1', NOW)).resolves.toMatchObject({
      numbers: {
        taps: 3,
        byKind: [{ label: 'Book a table', count: 2 }, { label: 'Quick links', count: 1 }],
        linksFrom: 1,
      },
    });
  });

  it('counts by kind before the label column exists', async () => {
    missingColumn = true;
    await expect(getLinkPageStats('a1', NOW)).resolves.toMatchObject({ status: 'ok', numbers: { taps: 3 } });
  });

  it.each(['link_in_bio_profiles', 'link_in_bio_page_views', 'link_in_bio_clicks'])('says so when %s cannot be read', async (table) => {
    failing = table;
    await expect(getLinkPageStats('a1', NOW)).resolves.toEqual({ status: 'error' });
  });
});
