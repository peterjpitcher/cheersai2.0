/**
 * The database returns at most 1,000 rows a read, and refuses a very long `in`
 * list. These read everything, a page and a chunk at a time.
 */

const PAGE_SIZE = 1000;
const IN_CHUNK = 100;

type ReadError = { message: string; code?: string };
type Page = { data: unknown; error: ReadError | null };
export type Read<T> = { data: T[]; error: null } | { data: null; error: ReadError };

/** `page` must order by something unique enough that rows do not move between pages. */
export async function readAll<T>(page: (from: number, to: number) => PromiseLike<Page>): Promise<Read<T>> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) return { data: null, error };
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return { data: rows, error: null };
  }
}

export async function readChunked<T>(
  ids: readonly string[],
  page: (chunk: string[], from: number, to: number) => PromiseLike<Page>,
): Promise<Read<T>> {
  const rows: T[] = [];
  for (let start = 0; start < ids.length; start += IN_CHUNK) {
    const chunk = ids.slice(start, start + IN_CHUNK);
    const read = await readAll<T>((from, to) => page(chunk, from, to));
    if (read.error) return read;
    rows.push(...read.data);
  }
  return { data: rows, error: null };
}
