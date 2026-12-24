/**
 * A read for a screen: a page at a time, stopping at `cap` rows. `truncated` says there were more,
 * so the screen can say so instead of showing partial figures as if they were everything.
 */
import { mustRead } from '@/lib/supabase/read';

const PAGE_SIZE = 1000;

export async function readCapped<T>(
  cap: number,
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>,
  context: string,
): Promise<{ rows: T[]; truncated: boolean }> {
  const rows: T[] = [];
  // One row past the cap is asked for, to know whether anything was left behind.
  for (let from = 0; from <= cap; from += PAGE_SIZE) {
    const batch = ((await mustRead(page(from, Math.min(from + PAGE_SIZE - 1, cap)), context)) ?? []) as T[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return { rows: rows.slice(0, cap), truncated: rows.length > cap };
}
