'use server';

import { randomUUID } from 'crypto';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { env } from '@/env';
import { ownedBrandIds, ownsBrand, requireOwnerContext } from '@/lib/auth/roles';
import { requireAuthContext } from '@/lib/auth/server';
import { activeBrandHasPinterest, brandHasPinterest } from '@/lib/connections/pinterest-access';
import {
  claimPinterestBoardChoice,
  createPinterestBoardChoice,
  findChosenPinterestBoard,
  readPinterestBoardChoice,
} from '@/lib/connections/pinterest-choice';
import { isPinterestConfigured, pinterestApiBaseUrl, pinterestClient } from '@/lib/connections/pinterest-config';
import {
  PINTEREST_BOARD_CHOICE_FAILURE_MESSAGES,
  PINTEREST_CONNECT_MESSAGES,
  PINTEREST_PROVIDER,
} from '@/lib/connections/pinterest-messages';
import {
  buildPinterestOAuthUrl,
  exchangePinterestCode,
  PinterestTokenError,
  type PinterestTokens,
} from '@/lib/connections/pinterest-oauth';
import { savePinterestConnection } from '@/lib/connections/pinterest-persist';
import { CONNECT_MESSAGES } from '@/lib/connections/messages';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import {
  getPinterestUserAccount,
  listPinterestBoards,
  PinterestApiError,
  type PinterestAccount,
  type PinterestBoard,
} from '@/lib/platform-send/pinterest/api';
import { PINTEREST_ID_PATTERN } from '@/lib/publishing/pin';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

const logger = createLogger('connections');

const OAUTH_STATE_EXPIRY_MS = 10 * 60 * 1000;
/** Creating a pin needs this; a sign-in that did not grant it is of no use. */
const PIN_WRITE_SCOPE = 'pins:write';

const choiceSchema = z.object({
  choice: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  boardId: z.string().regex(PINTEREST_ID_PATTERN),
});

/**
 * Pinterest connection actions (tasks/SPEC-linkedin-pinterest-and-new-brands.md,
 * Piece 5). Every action re-checks on the server that the brand has the
 * Pinterest switch on. Nothing here publishes anything.
 */
export async function initiatePinterestConnect(): Promise<{ success: boolean; redirectUrl?: string; error?: string }> {
  const ctx = await requireOwnerContext();
  const { accountId } = ctx;

  if (!activeBrandHasPinterest(ctx)) {
    logger.warn('Pinterest connect refused: the brand does not have Pinterest', { accountId, userId: ctx.user.id });
    return { success: false, error: PINTEREST_CONNECT_MESSAGES.notAvailable };
  }
  if (!isPinterestConfigured()) {
    logger.warn('Pinterest connect refused: the OAuth client is not configured', { accountId });
    return { success: false, error: PINTEREST_CONNECT_MESSAGES.notSetUp };
  }

  const state = randomUUID();
  const { error } = await createServiceSupabaseClient().from('oauth_states').insert({
    state,
    provider: PINTEREST_PROVIDER,
    expires_at: new Date(Date.now() + OAUTH_STATE_EXPIRY_MS).toISOString(),
    account_id: accountId,
    created_by: ctx.user.id,
  });
  if (error) {
    logger.error('could not store the Pinterest OAuth state', toLoggableError(error), { accountId });
    return { success: false, error: CONNECT_MESSAGES.startFailed };
  }
  return {
    success: true,
    redirectUrl: buildPinterestOAuthUrl({
      clientId: pinterestClient().clientId,
      siteUrl: env.client.NEXT_PUBLIC_SITE_URL,
      state,
    }),
  };
}

/** What to say when the account or board list could not be read. */
function listFailureMessage(status: number | null): string {
  if (status === 401 || status === 403) return PINTEREST_CONNECT_MESSAGES.permissionDenied;
  if (status === null || status === 429 || status >= 500) return PINTEREST_CONNECT_MESSAGES.unavailable;
  return PINTEREST_CONNECT_MESSAGES.listFailed;
}

/**
 * Finishes the sign-in. An account with one board is connected straight away;
 * several are stored, encrypted, for the owner to pick the default
 * (`boardChoice`); none stores nothing.
 */
export async function completePinterestConnect(
  code: string,
  stateParam: string,
): Promise<{ success: boolean; error?: string; boardChoice?: string }> {
  // The owner check is made against the brand that started the sign-in, below.
  const ctx = await requireAuthContext();
  const supabase = createServiceSupabaseClient();

  const { data: oauthState, error: stateError } = await supabase
    .from('oauth_states')
    .select('id, account_id, created_by')
    .eq('state', stateParam)
    .eq('provider', PINTEREST_PROVIDER)
    .is('used_at', null)
    .is('auth_code', null)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle<{ id: string; account_id: string | null; created_by: string | null }>();
  if (stateError) {
    logger.error('oauth_states lookup failed', toLoggableError(stateError), { provider: PINTEREST_PROVIDER, userId: ctx.user.id });
    return { success: false, error: CONNECT_MESSAGES.finishFailed };
  }
  if (!oauthState) return { success: false, error: CONNECT_MESSAGES.expiredLink };
  if (oauthState.created_by !== ctx.user.id) {
    logger.warn('Pinterest OAuth state refused: not started by the signed-in user', { stateId: oauthState.id, userId: ctx.user.id });
    return { success: false, error: CONNECT_MESSAGES.expiredLink };
  }

  const accountId = oauthState.account_id;
  if (!accountId) return { success: false, error: 'This connection is missing its brand. Please start it again.' };
  if (!ownsBrand(ctx, accountId)) {
    return { success: false, error: 'You no longer have owner access to the brand that started this connection.' };
  }
  const context = { accountId, provider: PINTEREST_PROVIDER, userId: ctx.user.id };

  // Used once: claimed before anything else, and only if still unused.
  const { data: marked, error: markError } = await supabase
    .from('oauth_states')
    .update({ used_at: new Date().toISOString() })
    .eq('id', oauthState.id)
    .eq('account_id', accountId)
    .eq('created_by', ctx.user.id)
    .is('used_at', null)
    .select('id');
  if (markError) {
    logger.error('could not mark the Pinterest OAuth state used', toLoggableError(markError), context);
    return { success: false, error: CONNECT_MESSAGES.finishFailed };
  }
  if (!marked?.length) return { success: false, error: CONNECT_MESSAGES.expiredLink };

  if (!brandHasPinterest(ctx, accountId)) {
    logger.warn('Pinterest callback refused: the brand does not have Pinterest', context);
    return { success: false, error: PINTEREST_CONNECT_MESSAGES.notAvailable };
  }
  if (!isPinterestConfigured()) return { success: false, error: PINTEREST_CONNECT_MESSAGES.notSetUp };

  let tokens: PinterestTokens;
  try {
    tokens = await exchangePinterestCode(code, { ...pinterestClient(), siteUrl: env.client.NEXT_PUBLIC_SITE_URL });
  } catch (error) {
    logger.warn('Pinterest code exchange failed', {
      ...context,
      kind: error instanceof PinterestTokenError ? error.kind : 'unexpected',
      status: error instanceof PinterestTokenError ? error.status : null,
    });
    return { success: false, error: PINTEREST_CONNECT_MESSAGES.loginFailed };
  }
  const { refreshToken } = tokens;
  if (!refreshToken) {
    logger.warn('Pinterest sign-in finished without a refresh token', context);
    return { success: false, error: PINTEREST_CONNECT_MESSAGES.noRefreshToken };
  }
  if (tokens.scopes.length && !tokens.scopes.includes(PIN_WRITE_SCOPE)) {
    logger.warn('Pinterest sign-in finished without the pin writing scope', context);
    return { success: false, error: PINTEREST_CONNECT_MESSAGES.permissionDenied };
  }

  let account: PinterestAccount;
  let boards: PinterestBoard[];
  let incomplete: boolean;
  try {
    const options = { apiBaseUrl: pinterestApiBaseUrl() };
    account = await getPinterestUserAccount(tokens.accessToken, options);
    ({ boards, incomplete } = await listPinterestBoards(tokens.accessToken, options));
  } catch (error) {
    const status = error instanceof PinterestApiError ? error.status : null;
    logger.warn('Pinterest board list failed: nothing was saved', { ...context, status });
    return { success: false, error: listFailureMessage(status) };
  }

  const [first, ...others] = boards;
  if (!first) return { success: false, error: PINTEREST_CONNECT_MESSAGES.noBoards };
  const stored = { ...tokens, refreshToken };

  if (!others.length) {
    const saved = await savePinterestConnection(supabase, { accountId, account, board: first, tokens: stored });
    if (!saved.success) return { success: false, error: saved.error };
    revalidatePath('/connections');
    revalidatePath('/');
    return { success: true };
  }

  const { data: current, error: currentError } = await supabase
    .from('social_connections')
    .select('metadata, status')
    .eq('account_id', accountId)
    .eq('provider', PINTEREST_PROVIDER)
    .maybeSingle<{ metadata: Record<string, unknown> | null; status: string | null }>();
  if (currentError) logger.warn('could not read the current Pinterest connection for the chooser', context);
  const currentBoardId = current?.metadata?.defaultBoardId;

  try {
    const boardChoice = await createPinterestBoardChoice(supabase, {
      userId: ctx.user.id,
      accountId,
      ...stored,
      account,
      incomplete,
      currentBoardId: current?.status !== 'needs_action' && typeof currentBoardId === 'string' ? currentBoardId : null,
      boards,
    });
    return { success: true, boardChoice };
  } catch (error) {
    logger.error('could not store the Pinterest board choice', toLoggableError(error), context);
    return { success: false, error: PINTEREST_CONNECT_MESSAGES.choiceSaveFailed };
  }
}

/** The owner picked a board. It must be one of those they were shown. */
export async function choosePinterestBoard(input: unknown): Promise<{ success: boolean; error?: string }> {
  const parsed = choiceSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: PINTEREST_BOARD_CHOICE_FAILURE_MESSAGES.not_found };

  const ctx = await requireAuthContext();
  const supabase = createServiceSupabaseClient();
  const read = await readPinterestBoardChoice(supabase, {
    token: parsed.data.choice,
    userId: ctx.user.id,
    ownedAccountIds: ownedBrandIds(ctx),
  });
  if (!read.ok) {
    logger.warn('Pinterest board choice refused', { reason: read.reason, userId: ctx.user.id });
    return { success: false, error: PINTEREST_BOARD_CHOICE_FAILURE_MESSAGES[read.reason] };
  }

  const { payload } = read.choice;
  const { accountId } = payload;
  const context = { accountId, provider: PINTEREST_PROVIDER, userId: ctx.user.id };

  const allowed = brandHasPinterest(ctx, accountId);
  const board = findChosenPinterestBoard(read.choice, parsed.data.boardId);
  if (allowed && !board) {
    return { success: false, error: 'That board was not in your list. Start again from the Connections screen.' };
  }

  // Single use: claimed before saving (or discarded when refused).
  let claimed: boolean;
  try {
    claimed = await claimPinterestBoardChoice(supabase, read.choice);
  } catch (error) {
    logger.error('could not claim the Pinterest board choice', toLoggableError(error), context);
    return { success: false, error: 'We could not finish this. Please start again from the Connections screen.' };
  }
  if (!allowed || !board) return { success: false, error: PINTEREST_CONNECT_MESSAGES.notAvailable };
  if (!claimed) return { success: false, error: PINTEREST_BOARD_CHOICE_FAILURE_MESSAGES.used };

  const saved = await savePinterestConnection(supabase, {
    accountId,
    account: payload.account,
    board,
    tokens: {
      accessToken: payload.accessToken,
      refreshToken: payload.refreshToken,
      expiresAt: payload.expiresAt,
      refreshTokenExpiresAt: payload.refreshTokenExpiresAt,
      scopes: payload.scopes,
    },
  });
  if (!saved.success) return { success: false, error: saved.error };

  revalidatePath('/connections');
  revalidatePath('/');
  return { success: true };
}
