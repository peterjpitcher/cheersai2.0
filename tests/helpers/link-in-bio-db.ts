/**
 * A small in-memory Supabase for the link-in-bio tests: two brands' rows, real
 * eq/in filtering, and a record of what was read, written and signed.
 */

export const BRAND_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const BRAND_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
export const ASSET_A = '11111111-1111-4111-8111-111111111111';
export const ASSET_B = '22222222-2222-4222-8222-222222222222';
export const TILE_A = '33333333-3333-4333-8333-333333333333';
export const TILE_B = '44444444-4444-4444-8444-444444444444';

type Row = Record<string, unknown>;
type DbError = { code: string; message: string };

export function createLinkInBioDb(seed: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {
    media_assets: [
      { id: ASSET_A, account_id: BRAND_A, media_type: 'image', storage_path: `${BRAND_A}/${ASSET_A}/a.jpg`, derived_variants: {} },
      { id: ASSET_B, account_id: BRAND_B, media_type: 'image', storage_path: `${BRAND_B}/${ASSET_B}/b.jpg`, derived_variants: {} },
    ],
    ...seed,
  };
  const reads: string[] = [];
  const writes: Array<{ table: string; row: Row }> = [];
  const signed: string[] = [];
  const failing = new Map<string, DbError>();

  function from(table: string) {
    const filters: Array<(row: Row) => boolean> = [];
    let written: Row | null = null;

    const run = () => {
      const error = failing.get(table) ?? null;
      if (error) return { data: null, error };
      if (written) return { data: [written], error: null };
      reads.push(table);
      return { data: (tables[table] ?? []).filter((row) => filters.every((f) => f(row))), error: null };
    };
    const one = async () => {
      const { data, error } = run();
      return { data: data?.[0] ?? null, error };
    };
    const write = (row: Row) => {
      written = { ...row };
      if (!failing.has(table)) writes.push({ table, row });
      return builder;
    };

    const builder = {
      select: () => builder,
      order: () => builder,
      limit: () => builder,
      returns: () => builder,
      eq: (column: string, value: unknown) => {
        if (!column.includes('.')) filters.push((row) => row[column] === value);
        return builder;
      },
      is: (column: string, value: null) => {
        filters.push((row) => (row[column] ?? null) === value);
        return builder;
      },
      in: (column: string, values: unknown[]) => {
        filters.push((row) => values.includes(row[column]));
        return builder;
      },
      insert: write,
      update: write,
      upsert: write,
      maybeSingle: one,
      single: one,
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve(run()).then(resolve, reject),
    };
    return builder;
  }

  const sign = (path: string) => {
    signed.push(path);
    return `https://signed.example/${path}`;
  };

  return {
    client: {
      from,
      storage: {
        from: () => ({
          createSignedUrl: async (path: string) => ({ data: { signedUrl: sign(path) }, error: null }),
          createSignedUrls: async (paths: string[]) => ({
            data: paths.map((path) => ({ path, signedUrl: sign(path), error: null })),
            error: null,
          }),
        }),
      },
    },
    tables,
    reads,
    writes,
    signed,
    fail(table: string) {
      failing.set(table, { code: 'XX000', message: `${table} unavailable` });
    },
  };
}
