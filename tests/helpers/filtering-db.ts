/**
 * A small in-memory stand-in for the Supabase client that applies the filters a
 * query asks for, so a test can see which rows a conditional update really
 * moved. `fail` makes one operation return an error; `oldStatusRule` refuses the
 * `uncertain` job status, as the database does before its migration.
 */

import { isDeepStrictEqual } from 'node:util';

export type Row = Record<string, unknown>;
const ROW_CAP = 1000;
type Operation = 'select' | 'update' | 'insert' | 'upsert' | 'delete';

interface Failure {
  table: string;
  operation: Operation;
  times: number;
  code?: string;
  when?: (payload: Row) => boolean;
}

export function filteringDb(tables: Record<string, Row[]>, { oldStatusRule = false } = {}) {
  const failures: Failure[] = [];

  const read = (row: Row, column: string): unknown =>
    column.includes('->>')
      ? (row[column.split('->>')[0]!] as Row | null | undefined)?.[column.split('->>')[1]!]
      : column.includes('.') ? (row[column.split('.')[0]!] as Row | undefined)?.[column.split('.')[1]!] : row[column];

  function from(table: string) {
    const rows = (tables[table] ??= []);
    const filters: Array<(row: Row) => boolean> = [];
    let operation: Operation = 'select';
    let payload: Row | Row[] = {};
    let max = Number.POSITIVE_INFINITY;
    let start = 0;
    let tooLong = false;
    let counted: 'exact' | 'head' | null = null;
    const sorts: Array<[string, number]> = [];

    const run = (): { data: Row[] | null; count?: number; error: { message: string; code?: string } | null } => {
      const failure = failures.find(
        (f) => f.table === table && f.operation === operation && f.times > 0 && (!f.when || f.when(payload as Row)),
      );
      // A very long `in` list makes a request address the server refuses.
      if (tooLong) return { data: null, error: { message: 'URI too long' } };
      if (failure) {
        failure.times -= 1;
        return { data: null, error: { message: 'connection reset', code: failure.code } };
      }
      if (oldStatusRule && table === 'publish_jobs' && (payload as Row).status === 'uncertain' && operation === 'update') {
        return { data: null, error: { message: 'publish_jobs_status_check', code: '23514' } };
      }
      if (operation === 'insert' || operation === 'upsert') {
        const added = (Array.isArray(payload) ? payload : [payload]).map((row) => ({
          // What the database fills in for a notice.
          ...(table === 'notifications' ? { id: `notice-${rows.length + 1}`, created_at: new Date().toISOString() } : {}),
          ...row,
        }));
        rows.push(...added);
        return { data: added, error: null };
      }
      const compare = (a: Row, b: Row) =>
        sorts.reduce((result, [column, way]) => result || way * String(a[column]).localeCompare(String(b[column])), 0);
      // As the hosted database does: a read returns at most 1,000 rows.
      const all = rows.filter((row) => filters.every((filter) => filter(row))).sort(compare);
      const matched = all.slice(start, start + Math.min(max, ROW_CAP));
      if (operation === 'update') matched.forEach((row) => Object.assign(row, payload));
      if (operation === 'delete') matched.forEach((row) => rows.splice(rows.indexOf(row), 1));
      if (counted === 'head') return { data: null, count: all.length, error: null };
      return { data: matched.map((row) => ({ ...row })), error: null, ...(counted ? { count: all.length } : {}) };
    };

    const builder: Record<string, unknown> = {
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
      maybeSingle: async () => {
        const result = run();
        return { data: result.data?.[0] ?? null, error: result.error };
      },
    };
    const where = (filter: (row: Row) => boolean) => (filters.push(filter), builder);
    // Only the one `or` the tests need: a column that is a value, or is not set.
    builder.or = (expression: string) => {
      const match = /^(\w+)\.eq\.(\w+),\1\.is\.null$/.exec(expression);
      return match ? where((row) => row[match[1]!] === match[2] || row[match[1]!] == null) : builder;
    };
    for (const method of ['returns']) builder[method] = () => builder;
    builder.select = (_columns?: string, options?: { count?: 'exact'; head?: boolean }) => (
      (counted = options?.count ? (options.head ? 'head' : 'exact') : counted), builder
    );
    builder.order = (column: string, options?: { ascending?: boolean }) =>
      (sorts.push([column, options?.ascending === false ? -1 : 1]), builder);
    builder.range = (from: number, to: number) => ((start = from), (max = to - from + 1), builder);
    builder.single = builder.maybeSingle;
    builder.limit = (count: number) => ((max = count), builder);
    builder.overlaps = (column: string, values: unknown[]) =>
      where((row) => ((row[column] as unknown[] | undefined) ?? []).some((entry) => values.includes(entry)));
    builder.like = (column: string, pattern: string) =>
      where((row) => String(row[column] ?? '').startsWith(pattern.replace(/%$/, '')));
    builder.not = (column: string, operator: string, value: unknown) =>
      where((row) =>
        operator === 'cs'
          ? !String(value).replace(/[{}]/g, '').split(',').every((entry) => (read(row, column) as string[] | undefined)?.includes(entry))
          : operator === 'is'
          ? (read(row, column) ?? null) !== value
          : !String(value).replace(/[()]/g, '').split(',').includes(String(read(row, column))),
      );
    builder.throwOnError = () => builder;
    builder.update = (value: Row) => ((operation = 'update'), (payload = value), builder);
    builder.insert = (value: Row | Row[]) => ((operation = 'insert'), (payload = value), builder);
    builder.upsert = (value: Row) => ((operation = 'upsert'), (payload = value), builder);
    // A JSON column is compared by value with the JSON text sent, as the database does.
    builder.eq = (column: string, value: unknown) =>
      where((row) => {
        const held = read(row, column);
        return held !== null && typeof held === 'object' && typeof value === 'string'
          ? isDeepStrictEqual(held, JSON.parse(value))
          : held === value;
      });
    builder.neq = (column: string, value: unknown) => where((row) => read(row, column) !== value);
    builder.delete = () => ((operation = 'delete'), builder);
    builder.filter = (path: string, _operator: string, value: string) => {
      const [column, key] = path.split('->>') as [string, string];
      return where((row) => (row[column] as Row | undefined)?.[key] === value);
    };
    builder.is = (column: string, value: unknown) => where((row) => (read(row, column) ?? null) === value);
    builder.in = (column: string, values: unknown[]) => {
      tooLong ||= values.length > 100;
      return where((row) => values.includes(read(row, column)));
    };
    builder.lt = (column: string, value: string) => where((row) => Date.parse(String(row[column])) < Date.parse(value));
    builder.lte = (column: string, value: string) => where((row) => Date.parse(String(row[column])) <= Date.parse(value));
    builder.gt = (column: string, value: string) => where((row) => Date.parse(String(row[column])) > Date.parse(value));
    builder.gte = builder.gt;
    // JSON containment: every key asked for matches, and a listed id is in the list.
    builder.contains = (column: string, wanted: Row | unknown[]) =>
      where((row) => {
        if (Array.isArray(wanted)) return wanted.every((entry) => ((row[column] as unknown[] | undefined) ?? []).includes(entry));
        const held = (row[column] ?? {}) as Row;
        return Object.entries(wanted).every(([key, value]) =>
          Array.isArray(value)
            ? value.every((entry) => ((held[key] as unknown[] | undefined) ?? []).includes(entry))
            : held[key] === value,
        );
      });
    return builder;
  }

  return {
    client: { from, rpc: async () => ({ data: null, error: null }) },
    tables,
    fail(failure: Omit<Failure, 'times'> & { times?: number }) {
      failures.push({ times: 1, ...failure });
    },
  };
}
