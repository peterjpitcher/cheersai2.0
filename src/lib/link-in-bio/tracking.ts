import 'server-only';

/**
 * Counting taps and views on public link-in-bio pages. Visitors are anonymous,
 * so every value is checked, each address is limited, and nothing here ever
 * throws: at worst a tap or view goes uncounted and is logged.
 * Kept apart from the server actions so an endpoint can reuse it.
 */

import { z } from 'zod';

import { consumeAuthRateLimit } from '@/lib/auth/rate-limit';
import { createLogger } from '@/lib/logging';
import { tryCreateServiceSupabaseClient } from '@/lib/supabase/service';

import { slugSchema } from './validation';

const MAX_REFERRER_LENGTH = 500;

const logger = createLogger('link-in-bio-tracking');
const tileIdSchema = z.string().uuid();

interface TrackingInput {
  slug: string;
  referrer: string | null;
  /** The visitor's address, from clientIpFromHeaders(). */
  ip: string;
}

function cleanReferrer(referrer: unknown): string | null {
  return typeof referrer === 'string' && referrer ? referrer.slice(0, MAX_REFERRER_LENGTH) : null;
}

/** The service client and the published page to count against, or null if this must not be counted. */
async function countablePage(slug: string, ip: string) {
  if (!slugSchema.safeParse(slug).success) return null;

  const limit = await consumeAuthRateLimit('link_in_bio_tracking', { email: '', ip });
  if (limit.status !== 'allowed') return null;

  const supabase = tryCreateServiceSupabaseClient();
  if (!supabase) throw new Error('Supabase service credentials not configured');

  const { data: profile, error } = await supabase
    .from('link_in_bio_profiles')
    .select('id, account_id, is_published')
    .eq('slug', slug)
    .maybeSingle<{ id: string; account_id: string; is_published: boolean | null }>();
  if (error) throw error;
  if (!profile?.is_published) return null;

  return { supabase, profile };
}

function reportUncounted(what: 'tap' | 'view', error: unknown): void {
  logger.warn(`link-in-bio ${what} not counted`, {
    error: error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error),
  });
}

export async function recordTileClick({ slug, tileId, referrer, ip }: TrackingInput & { tileId: string }): Promise<void> {
  try {
    if (!tileIdSchema.safeParse(tileId).success) return;

    const page = await countablePage(slug, ip);
    if (!page) return;
    const { supabase, profile } = page;

    // The tile must be one of this page's brand's tiles.
    const { data: tile, error: tileError } = await supabase
      .from('link_in_bio_tiles')
      .select('id')
      .eq('id', tileId)
      .eq('account_id', profile.account_id)
      .maybeSingle<{ id: string }>();
    if (tileError) throw tileError;
    if (!tile) return;

    const { error } = await supabase.from('link_in_bio_clicks').insert({
      profile_id: profile.id,
      tile_id: tileId,
      click_type: 'tile',
      referrer: cleanReferrer(referrer),
    });
    if (error) throw error;
  } catch (error) {
    reportUncounted('tap', error);
  }
}

export async function recordPageView({ slug, referrer, ip }: TrackingInput): Promise<void> {
  try {
    const page = await countablePage(slug, ip);
    if (!page) return;

    const { error } = await page.supabase.from('link_in_bio_page_views').insert({
      profile_id: page.profile.id,
      referrer: cleanReferrer(referrer),
    });
    if (error) throw error;
  } catch (error) {
    reportUncounted('view', error);
  }
}
