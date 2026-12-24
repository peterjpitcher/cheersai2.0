/**
 * A small in-memory Supabase for the paid ads tables. It applies the filters a query asks
 * for, attaches a campaign's ad sets and ads when they are selected, and can be told to make
 * a write or read fail.
 */
import { orPredicate } from './postgrest-or';

export type Row = Record<string, unknown>;
type Operation = 'select' | 'update' | 'insert' | 'upsert' | 'delete';

interface Failure {
  table: string;
  operation: Operation;
  times?: number;
  when?: (payload: Row) => boolean;
}

export function campaignsDb(tables: Record<string, Row[]>) {
  const failures: Array<Failure & { left: number }> = [];
  const writes: Array<{ table: string; operation: Operation; payload: Row; rows: number }> = [];
  let inserted = 0;

  function withChildren(table: string, row: Row, columns: string): Row {
    const copy = { ...row };
    if (table === 'meta_campaigns' && columns.includes('ad_sets')) {
      copy.ad_sets = (tables.ad_sets ?? [])
        .filter((set) => set.campaign_id === row.id)
        .map((set) => ({ ...set, ads: (tables.ads ?? []).filter((ad) => ad.adset_id === set.id).map((ad) => ({ ...ad })) }));
    }
    if (table === 'ad_sets' && /\bads\s*\(/.test(columns)) {
      copy.ads = (tables.ads ?? []).filter((ad) => ad.adset_id === row.id).map((ad) => ({ ...ad }));
    }
    return copy;
  }

  function from(table: string) {
    const rows = (tables[table] ??= []);
    const filters: Array<(row: Row) => boolean> = [];
    let operation: Operation = 'select';
    let payload: Row | Row[] = {};
    let columns = '*';
    let countOnly = false;
    let max = Number.POSITIVE_INFINITY;
    let from_ = 0;

    const run = () => {
      const failure = failures.find(
        (f) => f.table === table && f.operation === operation && f.left > 0 && (!f.when || f.when(payload as Row)),
      );
      if (failure) {
        failure.left -= 1;
        return { data: null, count: null, error: { message: 'connection reset' } };
      }
      if (operation === 'insert' || operation === 'upsert') {
        const added = (Array.isArray(payload) ? payload : [payload]).map((row) => ({
          id: `new-${++inserted}`,
          ...row,
        }));
        rows.push(...added);
        writes.push({ table, operation, payload: added[0]!, rows: added.length });
        return { data: added, count: added.length, error: null };
      }
      const matched = rows.filter((row) => filters.every((filter) => filter(row))).slice(from_, from_ + max);
      if (operation === 'update') matched.forEach((row) => Object.assign(row, payload));
      if (operation === 'delete') matched.forEach((row) => rows.splice(rows.indexOf(row), 1));
      if (operation !== 'select') writes.push({ table, operation, payload: payload as Row, rows: matched.length });
      return {
        data: countOnly ? null : matched.map((row) => withChildren(table, row, columns)),
        count: matched.length,
        error: null,
      };
    };

    const builder: Record<string, unknown> = {
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
        Promise.resolve(run()).then(resolve, reject),
      maybeSingle: async () => {
        const result = run();
        return { data: result.data?.[0] ?? null, error: result.error };
      },
      single: async () => {
        const result = run();
        const row = result.data?.[0] ?? null;
        return { data: row, error: result.error ?? (row ? null : { message: 'no rows', code: 'PGRST116' }) };
      },
    };
    const where = (filter: (row: Row) => boolean) => (filters.push(filter), builder);
    builder.select = (value?: string, options?: { head?: boolean }) => {
      columns = value ?? '*';
      countOnly = Boolean(options?.head);
      return builder;
    };
    builder.order = () => builder;
    builder.returns = () => builder;
    builder.limit = (count: number) => ((max = count), builder);
    builder.range = (start: number, end: number) => ((from_ = start), (max = end - start + 1), builder);
    builder.update = (value: Row) => ((operation = 'update'), (payload = value), builder);
    builder.insert = (value: Row | Row[]) => ((operation = 'insert'), (payload = value), builder);
    builder.upsert = (value: Row) => ((operation = 'upsert'), (payload = value), builder);
    builder.delete = () => ((operation = 'delete'), builder);
    builder.eq = (column: string, value: unknown) => where((row) => row[column] === value);
    builder.is = (column: string, value: unknown) => where((row) => (row[column] ?? null) === value);
    builder.not = (column: string, _operator: string, value: unknown) => where((row) => (row[column] ?? null) !== value);
    builder.neq = (column: string, value: unknown) => where((row) => row[column] !== value);
    builder.in = (column: string, values: unknown[]) => where((row) => values.includes(row[column]));
    builder.gte = (column: string, value: string) => where((row) => String(row[column]) >= value);
    builder.or = (filter: string) => where(orPredicate(filter));
    return builder;
  }

  return {
    client: {
      from,
      rpc: async () => ({ data: null, error: null }),
      storage: {
        from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'https://signed.example/img' }, error: null }) }),
      },
    },
    tables,
    writes,
    fail(failure: Failure) {
      failures.push({ ...failure, left: failure.times ?? 1 });
    },
  };
}
