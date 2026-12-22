'use server';

import { randomUUID } from 'crypto';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { ownedBrandIds, ownsBrand, requireOwnerContext } from '@/lib/auth/roles';
import { requireAuthContext } from '@/lib/auth/server';
import { activeBrandHasLinkedIn, brandHasLinkedIn } from '@/lib/connections/linkedin-access';
import { claimLinkedInChoice, createLinkedInChoice, readLinkedInChoice } from '@/lib/connections/linkedin-choice';
import {
  LINKEDIN_CHOICE_FAILURE_MESSAGES,
  LINKEDIN_CONNECT_MESSAGES,
  LINKEDIN_ORGANISATION_URN_PATTERN,
  LINKEDIN_POST_SCOPE,
  LINKEDIN_PROVIDER,
} from '@/lib/connections/linkedin-messages';
import {
  buildLinkedInOAuthUrl,
  exchangeLinkedInCode,
  isLinkedInConfigured,
  LinkedInTokenError,
  type LinkedInTokens,
} from '@/lib/connections/linkedin-oauth';
import {
  listAdministeredOrganisations,
  LinkedInListError,
  type LinkedInAdministeredPages,
} from '@/lib/connections/linkedin-organisations';
import { saveLinkedInConnection } from '@/lib/connections/linkedin-persist';
import { CONNECT_MESSAGES } from '@/lib/connections/messages';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

const logger = createLogger('connections');

const OAUTH_STATE_EXPIRY_MS = 10 * 60 * 1000;

const choiceSchema = z.object({
  choice: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  organisationUrn: z.string().regex(LINKEDIN_ORGANISATION_URN_PATTERN),
});

/**
 * LinkedIn connection actions (tasks/SPEC-linkedin-pinterest-and-new-brands.md,
 * Piece 3). Every action re-checks on the server that the brand has the
 * LinkedIn switch on. Nothing here publishes anything.
 */
export async function initiateLinkedInConnect(): Promise<{ success: boolean; redirectUrl?: string; error?: string }> {
  const ctx = await requireOwnerContext();
  const { accountId } = ctx;

  if (!activeBrandHasLinkedIn(ctx)) {
    logger.warn('LinkedIn connect refused: the brand does not have LinkedIn', { accountId, userId: ctx.user.id });
    return { success: false, error: LINKEDIN_CONNECT_MESSAGES.notAvailable };
  }
  if (!isLinkedInConfigured()) {
    logger.warn('LinkedIn connect refused: the OAuth client is not configured', { accountId });
    return { success: false, error: LINKEDIN_CONNECT_MESSAGES.notSetUp };
  }

  const state = randomUUID();
  const { error } = await createServiceSupabaseClient().from('oauth_states').insert({
    state,
    provider: LINKEDIN_PROVIDER,
    expires_at: new Date(Date.now() + OAUTH_STATE_EXPIRY_MS).toISOString(),
    account_id: accountId,
    created_by: ctx.user.id,
  });
  if (error) {
    logger.error('could not store the LinkedIn OAuth state', toLoggableError(error), { accountId });
    return { success: false, error: CONNECT_MESSAGES.startFailed };
  }
  return { success: true, redirectUrl: buildLinkedInOAuthUrl(state) };
}

/**
 * Finishes the sign-in. One administered page is connected straight away;
 * several are stored, encrypted, for the owner to choose from
 * (`organisationChoice`); none stores nothing.
 */
export async function completeLinkedInConnect(
  code: string,
  stateParam: string,
): Promise<{ success: boolean; error?: string; organisationChoice?: string }> {
  // The owner check is made against the brand that started the sign-in, below.
  const ctx = await requireAuthContext();
  const supabase = createServiceSupabaseClient();

  const { data: oauthState, error: stateError } = await supabase
    .from('oauth_states')
    .select('id, account_id, created_by')
    .eq('state', stateParam)
    .eq('provider', LINKEDIN_PROVIDER)
    .is('used_at', null)
    .is('auth_code', null)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle<{ id: string; account_id: string | null; created_by: string | null }>();
  if (stateError) {
    logger.error('oauth_states lookup failed', toLoggableError(stateError), { provider: LINKEDIN_PROVIDER, userId: ctx.user.id });
    return { success: false, error: CONNECT_MESSAGES.finishFailed };
  }
  if (!oauthState) return { success: false, error: CONNECT_MESSAGES.expiredLink };
  if (oauthState.created_by !== ctx.user.id) {
    logger.warn('LinkedIn OAuth state refused: not started by the signed-in user', { stateId: oauthState.id, userId: ctx.user.id });
    return { success: false, error: CONNECT_MESSAGES.expiredLink };
  }

  const accountId = oauthState.account_id;
  if (!accountId) return { success: false, error: 'This connection is missing its brand. Please start it again.' };
  if (!ownsBrand(ctx, accountId)) {
    return { success: false, error: 'You no longer have owner access to the brand that started this connection.' };
  }
  const context = { accountId, provider: LINKEDIN_PROVIDER, userId: ctx.user.id };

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
    logger.error('could not mark the LinkedIn OAuth state used', toLoggableError(markError), context);
    return { success: false, error: CONNECT_MESSAGES.finishFailed };
  }
  if (!marked?.length) return { success: false, error: CONNECT_MESSAGES.expiredLink };

  if (!brandHasLinkedIn(ctx, accountId)) {
    logger.warn('LinkedIn callback refused: the brand does not have LinkedIn', context);
    return { success: false, error: LINKEDIN_CONNECT_MESSAGES.notAvailable };
  }
  if (!isLinkedInConfigured()) return { success: false, error: LINKEDIN_CONNECT_MESSAGES.notSetUp };

  let tokens: LinkedInTokens;
  try {
    tokens = await exchangeLinkedInCode(code);
  } catch (error) {
    logger.warn('LinkedIn code exchange failed', {
      ...context,
      kind: error instanceof LinkedInTokenError ? error.kind : 'unexpected',
      status: error instanceof LinkedInTokenError ? error.status : null,
    });
    return { success: false, error: LINKEDIN_CONNECT_MESSAGES.loginFailed };
  }
  if (tokens.scopes.length && !tokens.scopes.includes(LINKEDIN_POST_SCOPE)) {
    logger.warn('LinkedIn sign-in finished without the posting scope', context);
    return { success: false, error: LINKEDIN_CONNECT_MESSAGES.permissionDenied };
  }

  let pages: LinkedInAdministeredPages;
  try {
    pages = await listAdministeredOrganisations(tokens.accessToken);
  } catch (error) {
    const kind = error instanceof LinkedInListError ? error.kind : 'failed';
    logger.warn('LinkedIn company page list failed: nothing was saved', {
      ...context,
      kind,
      status: error instanceof LinkedInListError ? error.status : null,
    });
    const message = {
      permission_denied: LINKEDIN_CONNECT_MESSAGES.permissionDenied,
      unavailable: LINKEDIN_CONNECT_MESSAGES.unavailable,
      failed: LINKEDIN_CONNECT_MESSAGES.listFailed,
    }[kind];
    return { success: false, error: message };
  }

  const [first, ...others] = pages.organisations;
  if (!first) return { success: false, error: LINKEDIN_CONNECT_MESSAGES.noOrganisations };

  if (!others.length) {
    const saved = await saveLinkedInConnection(supabase, { accountId, organisation: first, tokens, memberUrn: pages.memberUrn });
    if (!saved.success) return { success: false, error: saved.error };
    revalidatePath('/connections');
    revalidatePath('/');
    return { success: true };
  }

  const { data: current, error: currentError } = await supabase
    .from('social_connections')
    .select('platform_account_id, status')
    .eq('account_id', accountId)
    .eq('provider', LINKEDIN_PROVIDER)
    .maybeSingle<{ platform_account_id: string | null; status: string | null }>();
  if (currentError) logger.warn('could not read the current LinkedIn connection for the chooser', context);

  try {
    const organisationChoice = await createLinkedInChoice(supabase, {
      userId: ctx.user.id,
      accountId,
      ...tokens,
      memberUrn: pages.memberUrn,
      currentOrganisationUrn: current && current.status !== 'needs_action' ? current.platform_account_id : null,
      organisations: pages.organisations,
    });
    return { success: true, organisationChoice };
  } catch (error) {
    logger.error('could not store the LinkedIn company page choice', toLoggableError(error), context);
    return { success: false, error: LINKEDIN_CONNECT_MESSAGES.choiceSaveFailed };
  }
}

/** The owner picked a page. It must be one of those they were shown. */
export async function chooseLinkedInOrganisation(input: unknown): Promise<{ success: boolean; error?: string }> {
  const parsed = choiceSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: LINKEDIN_CHOICE_FAILURE_MESSAGES.not_found };

  const ctx = await requireAuthContext();
  const supabase = createServiceSupabaseClient();
  const read = await readLinkedInChoice(supabase, {
    token: parsed.data.choice,
    userId: ctx.user.id,
    ownedAccountIds: ownedBrandIds(ctx),
  });
  if (!read.ok) {
    logger.warn('LinkedIn company page choice refused', { reason: read.reason, userId: ctx.user.id });
    return { success: false, error: LINKEDIN_CHOICE_FAILURE_MESSAGES[read.reason] };
  }

  const { payload } = read.choice;
  const { accountId } = payload;
  const context = { accountId, provider: LINKEDIN_PROVIDER, userId: ctx.user.id };

  const allowed = brandHasLinkedIn(ctx, accountId);
  const organisation = payload.organisations.find((candidate) => candidate.urn === parsed.data.organisationUrn);
  if (allowed && !organisation) {
    return { success: false, error: 'That company page was not in your list. Start again from the Connections screen.' };
  }

  // Single use: claimed before saving (or discarded when refused).
  let claimed: boolean;
  try {
    claimed = await claimLinkedInChoice(supabase, read.choice);
  } catch (error) {
    logger.error('could not claim the LinkedIn company page choice', toLoggableError(error), context);
    return { success: false, error: 'We could not finish this. Please start again from the Connections screen.' };
  }
  if (!allowed || !organisation) return { success: false, error: LINKEDIN_CONNECT_MESSAGES.notAvailable };
  if (!claimed) return { success: false, error: LINKEDIN_CHOICE_FAILURE_MESSAGES.used };

  const saved = await saveLinkedInConnection(supabase, {
    accountId,
    organisation,
    memberUrn: payload.memberUrn,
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
