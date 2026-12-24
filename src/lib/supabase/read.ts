import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

/**
 * Supabase reports a failed query in `error` and leaves `data` empty, so a read
 * that ignores `error` shows a failure as "nothing there". These helpers log the
 * failure (which also sends it to Sentry) and throw, so the caller's error
 * screen or error result is what the person sees.
 */
const logger = createLogger('read');

export class ReadError extends Error {
  readonly cause?: unknown;

  constructor(context: string, cause?: unknown) {
    super(`Could not read ${context}`);
    this.name = 'ReadError';
    this.cause = cause;
  }
}

/** Log a failed read and return the error to throw. */
export function readFailure(context: string, error: unknown, metadata?: Record<string, unknown>): ReadError {
  logger.error(`could not read ${context}`, toLoggableError(error), metadata);
  return new ReadError(context, error);
}

/** The rows of a query, or a thrown ReadError. `await mustRead(db.from(...).select(...), 'the post list')` */
export async function mustRead<T>(
  query: PromiseLike<{ data: T; error: unknown }>,
  context: string,
): Promise<T> {
  const { data, error } = await query;
  if (error) throw readFailure(context, error);
  return data;
}

/** The count of a `{ count: 'exact' }` query, or a thrown ReadError. */
export async function mustCount(
  query: PromiseLike<{ count: number | null; error: unknown }>,
  context: string,
): Promise<number> {
  const { count, error } = await query;
  if (error) throw readFailure(context, error);
  return count ?? 0;
}

const PAGE_SIZE = 1000;

/**
 * Every row of a query that may pass the 1,000 row limit of one request. `page`
 * builds the query for one range and must order by a stable column.
 */
export async function mustReadAll<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  context: string,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const batch = (await mustRead(page(from, from + PAGE_SIZE - 1), context)) ?? [];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return rows;
  }
}

export type Settled<T> = { ok: true; value: T } | { ok: false };
