/**
 * A small in-memory Supabase that really applies `eq` and `in`, so a test can
 * hold two brands' rows and check that each brand's queries are scoped to it.
 */

export type Row = Record<string, unknown>;

interface Result {
  data: unknown;
  error: { code?: string; message: string } | null;
}

/** Postgres `@>` for the two shapes the app uses: arrays and flat objects. */
function holds(held: unknown, wanted: unknown): boolean {
  if (Array.isArray(wanted)) return Array.isArray(held) && wanted.every((value) => held.includes(value));
  if (wanted && typeof wanted === 'object') {
    return Object.entries(wanted).every(([key, value]) => holds((held as Row | null)?.[key], value));
  }
  return held === wanted;
}

export function createTwoBrandDb(seed: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {};
  for (const [name, rows] of Object.entries(seed)) tables[name] = rows.map((row) => ({ ...row }));

  const signed: string[] = [];
  const downloaded: string[] = [];
  const removed: string[] = [];
  const hooks: { beforeInsert?: (table: string, row: Row) => void; readError?: string } = {};
  let nextId = 0;

  const read = (row: Row, column: string): unknown =>
    column.split('.').reduce<unknown>((value, key) => (value as Row | null | undefined)?.[key], row) ?? null;

  function from(table: string) {
    const filters: Array<(row: Row) => boolean> = [];
    let operation: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select';
    let payload: Row[] = [];
    let cap: number | null = null;

    const run = (): Result => {
      const rows = (tables[table] ??= []);
      if (operation === 'select' && hooks.readError === table) {
        return { data: null, error: { message: 'read failed' } };
      }
      if (operation === 'insert' || operation === 'upsert') {
        const stored: Row[] = [];
        for (const item of payload) {
          hooks.beforeInsert?.(table, item);
          const row = { id: `${table}-${++nextId}`, ...item };
          const clash = rows.find((existing) => existing.id === row.id);
          if (clash && operation === 'insert') {
            return { data: null, error: { code: '23505', message: 'duplicate key' } };
          }
          if (clash) Object.assign(clash, row);
          else rows.push(row);
          stored.push(clash ?? row);
        }
        return { data: stored, error: null };
      }
      let matched = rows.filter((row) => filters.every((filter) => filter(row)));
      if (cap !== null) matched = matched.slice(0, cap);
      if (operation === 'update') matched.forEach((row) => Object.assign(row, payload[0]));
      if (operation === 'delete') tables[table] = rows.filter((row) => !matched.includes(row));
      return { data: matched.map((row) => ({ ...row })), error: null };
    };

    const first = (required: boolean): Result => {
      const result = run();
      if (result.error) return result;
      const row = (result.data as Row[])[0] ?? null;
      return { data: row, error: !row && required ? { message: 'no rows', code: 'PGRST116' } : null };
    };

    const builder: Record<string, unknown> = {};
    const chain = (apply: (...args: never[]) => void) =>
      (...args: unknown[]) => {
        apply(...(args as never[]));
        return builder;
      };
    const write = (kind: 'insert' | 'update' | 'upsert') =>
      chain((value: Row | Row[]) => {
        operation = kind;
        payload = Array.isArray(value) ? value : [value];
      });

    Object.assign(builder, {
      select: chain(() => undefined),
      insert: write('insert'),
      update: write('update'),
      upsert: write('upsert'),
      delete: chain(() => {
        operation = 'delete';
      }),
      eq: chain((column: string, value: unknown) => filters.push((row) => read(row, column) === value)),
      neq: chain((column: string, value: unknown) => filters.push((row) => read(row, column) !== value)),
      is: chain((column: string, value: unknown) => filters.push((row) => read(row, column) === value)),
      in: chain((column: string, values: unknown[]) => filters.push((row) => values.includes(read(row, column)))),
      overlaps: chain((column: string, values: unknown[]) =>
        filters.push((row) => ((read(row, column) as unknown[] | null) ?? []).some((entry) => values.includes(entry)))),
      like: chain((column: string, pattern: string) =>
        filters.push((row) => String(read(row, column) ?? '').startsWith(pattern.replace(/%$/, '')))),
      contains: chain((column: string, wanted: unknown) => filters.push((row) => holds(read(row, column), wanted))),
      not: chain(() => undefined),
      gte: chain(() => undefined),
      lte: chain(() => undefined),
      lt: chain(() => undefined),
      gt: chain(() => undefined),
      or: chain(() => undefined),
      order: chain(() => undefined),
      range: chain(() => undefined),
      returns: chain(() => undefined),
      throwOnError: chain(() => undefined),
      limit: chain((count: number) => {
        cap = count;
      }),
      single: async () => first(true),
      maybeSingle: async () => first(false),
      then: (resolve: (value: Result) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve().then(run).then(resolve, reject),
    });
    return builder;
  }

  const sign = (path: string) => {
    signed.push(path);
    return `https://storage.test/${path}`;
  };

  const client = {
    from: (table: string) => from(table),
    rpc: async () => ({ data: null, error: null }),
    storage: {
      getBucket: async () => ({ data: { name: 'media' }, error: null }),
      updateBucket: async () => ({ error: null }),
      from: () => ({
        createSignedUrl: async (path: string) => ({ data: { signedUrl: sign(path) }, error: null }),
        createSignedUrls: async (paths: string[]) => ({
          data: paths.map((path) => ({ path, signedUrl: sign(path), error: null })),
          error: null,
        }),
        download: async (path: string) => {
          downloaded.push(path);
          return { data: null, error: { message: 'not stored in this fake' } };
        },
        exists: async () => ({ data: true, error: null }),
        remove: async (paths: string[]) => {
          removed.push(...paths);
          return { error: null };
        },
      }),
    },
  };

  return {
    client,
    hooks,
    signed,
    downloaded,
    removed,
    rows: (table: string): Row[] => tables[table] ?? [],
  };
}
