/**
 * The numbers shown beside the editor: views, taps by kind and the top links
 * for the last 28 days. The tap tables have no brand column, so everything is
 * read through the brand's own page id.
 */

import { DateTime } from 'luxon';

import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { createLogger } from '@/lib/logging';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

import { TAP_KINDS, TAP_KIND_LABELS, type TapKind } from './actions';

export const STATS_DAYS = 28;
const PAGE_SIZE = 1000;
const MAX_ROWS = 50_000;
const TOP_LINKS = 5;

const logger = createLogger('link-in-bio');

export interface LinkPageNumbers {
  views: number;
  taps: number;
  byKind: Array<{ label: string; count: number }>;
  topLinks: Array<{ label: string; count: number }>;
  /** Set when not every tap could be read: the top links come from this many of the latest. */
  linksFrom?: number;
}

export type LinkPageStats =
  | { status: 'ok'; numbers: LinkPageNumbers }
  | { status: 'no_page' }
  | { status: 'error' };

interface ClickRow {
  click_type: string;
  link_label?: string | null;
}

function ranked(counts: Map<string, number>): Array<{ label: string; count: number }> {
  return [...counts]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export async function getLinkPageStats(accountId: string, now: DateTime = DateTime.now()): Promise<LinkPageStats> {
  try {
    const service = createServiceSupabaseClient();
    const { data: profile, error: profileError } = await service
      .from('link_in_bio_profiles')
      .select('id')
      .eq('account_id', accountId)
      .maybeSingle<{ id: string }>();
    if (profileError) throw profileError;
    if (!profile) return { status: 'no_page' };

    // Whole days on the London clock, today included.
    const since = now.setZone(DEFAULT_TIMEZONE).startOf('day').minus({ days: STATS_DAYS - 1 }).toUTC().toISO()!;

    const { count: views, error: viewsError } = await service
      .from('link_in_bio_page_views')
      .select('*', { count: 'exact', head: true })
      .eq('profile_id', profile.id)
      .gte('created_at', since);
    if (viewsError) throw viewsError;

    // Totals are counted by the database, so they stay true however many there are.
    const countTaps = async (kind?: TapKind): Promise<number> => {
      let query = service
        .from('link_in_bio_clicks')
        .select('*', { count: 'exact', head: true })
        .eq('profile_id', profile.id)
        .gte('created_at', since);
      if (kind) query = query.eq('click_type', kind);
      const { count, error } = await query;
      if (error) throw error;
      return count ?? 0;
    };
    const taps = await countTaps();

    // Link labels arrive with a migration; without it the kinds still count.
    let columns = 'click_type, link_label';
    const rows: ClickRow[] = [];
    while (rows.length < Math.min(taps, MAX_ROWS)) {
      // The database may return fewer rows than asked for, so carry on from what has arrived.
      const { data, error } = await service
        .from('link_in_bio_clicks')
        .select(columns)
        .eq('profile_id', profile.id)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .range(rows.length, rows.length + PAGE_SIZE - 1);
      if (error) {
        if (columns !== 'click_type' && error.message?.includes('link_label')) {
          columns = 'click_type';
          continue;
        }
        throw error;
      }
      const batch = (data ?? []) as unknown as ClickRow[];
      if (!batch.length) break;
      rows.push(...batch);
    }
    const partial = rows.length < taps;

    const byKind = new Map<string, number>();
    const byLink = new Map<string, number>();
    const add = (counts: Map<string, number>, label: string, count: number) =>
      counts.set(label, (counts.get(label) ?? 0) + count);
    for (const row of rows) {
      const kind = TAP_KINDS.find((value): value is TapKind => value === row.click_type);
      const kindLabel = kind ? TAP_KIND_LABELS[kind] : 'Other';
      add(byKind, kindLabel, 1);
      add(byLink, row.link_label?.trim() || kindLabel, 1);
    }
    if (partial) {
      byKind.clear();
      const counts = await Promise.all(TAP_KINDS.map(async (kind) => [kind, await countTaps(kind)] as const));
      for (const [kind, count] of counts) if (count) add(byKind, TAP_KIND_LABELS[kind], count);
    }

    return {
      status: 'ok',
      numbers: {
        views: views ?? 0,
        taps,
        byKind: ranked(byKind),
        topLinks: ranked(byLink).slice(0, TOP_LINKS),
        ...(partial ? { linksFrom: rows.length } : {}),
      },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error);
    logger.error('could not read the public page numbers', error instanceof Error ? error : undefined, { accountId, error: message });
    return { status: 'error' };
  }
}
