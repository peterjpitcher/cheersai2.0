/**
 * The boards a brand's pin can go on, its default board and its website, for the
 * wizard. Server only; the caller has already checked the brand's switch. The
 * board list is read from Pinterest when asked; if that fails, only the default
 * board is offered. No token leaves this module.
 */

import { isPinterestConfigured, pinterestApiBaseUrl, pinterestClient } from '@/lib/connections/pinterest-config';
import { PINTEREST_PROVIDER } from '@/lib/connections/pinterest-messages';
import { getPinterestAccessToken } from '@/lib/connections/pinterest-token';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import { listPinterestBoards } from '@/lib/platform-send/pinterest/api';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

const logger = createLogger('connections');

export interface PinterestPinDefaults {
  boards: Array<{ id: string; name: string }>;
  defaultBoardId: string | null;
  websiteUrl: string | null;
}

export async function getPinterestPinDefaults(accountId: string): Promise<PinterestPinDefaults> {
  const db = createServiceSupabaseClient();
  const context = { accountId, provider: PINTEREST_PROVIDER };

  const { data: connection, error } = await db
    .from('social_connections')
    .select('status, metadata')
    .eq('account_id', accountId)
    .eq('provider', PINTEREST_PROVIDER)
    .maybeSingle<{ status: string | null; metadata: Record<string, unknown> | null }>();
  if (error) logger.warn('could not read the Pinterest connection for the pin fields', context);

  const { data: profile, error: profileError } = await db
    .from('link_in_bio_profiles')
    .select('website_url')
    .eq('account_id', accountId)
    .maybeSingle<{ website_url: string | null }>();
  if (profileError) logger.warn('could not read the website for the pin link', context);

  const metadata = connection?.status === 'active' ? (connection.metadata ?? {}) : {};
  const defaultBoardId = typeof metadata.defaultBoardId === 'string' ? metadata.defaultBoardId : null;
  const defaultName = typeof metadata.defaultBoardName === 'string' ? metadata.defaultBoardName : 'Default board';
  let boards = defaultBoardId ? [{ id: defaultBoardId, name: defaultName }] : [];

  if (connection?.status === 'active' && isPinterestConfigured()) {
    try {
      const token = await getPinterestAccessToken(db, accountId, { client: pinterestClient() });
      if (token.ok) {
        const listed = await listPinterestBoards(token.accessToken, { apiBaseUrl: pinterestApiBaseUrl() });
        if (listed.boards.length) boards = listed.boards.map(({ id, name }) => ({ id, name }));
      }
    } catch (listError) {
      logger.warn('could not list Pinterest boards for the pin fields', {
        ...context,
        message: toLoggableError(listError).message,
      });
    }
  }

  return { boards, defaultBoardId, websiteUrl: profile?.website_url ?? null };
}
