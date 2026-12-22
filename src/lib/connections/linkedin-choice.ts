/**
 * Server-side hand-off between the LinkedIn callback and the owner's choice of
 * company page, when they administer more than one. The same pattern as the
 * Google location choice (./google-choice.ts): one oauth_states row holding an
 * AES-256-GCM payload, bound to the person who signed in, single use, ten
 * minutes.
 */

import { randomBytes } from 'crypto';

import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

import {
  LINKEDIN_ORGANISATION_CHOICE_PATH,
  LINKEDIN_ORGANISATION_URN_PATTERN,
  LINKEDIN_PROVIDER,
  type LinkedInChoiceFailure,
} from '@/lib/connections/linkedin-messages';
import { createLogger } from '@/lib/logging';
import { decrypt, encrypt } from '@/lib/token-vault';

const logger = createLogger('connections');

export const LINKEDIN_CHOICE_TTL_MS = 10 * 60 * 1000;

/** base64url of 32 random bytes. Anything else is refused before a query runs. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const payloadSchema = z.object({
  version: z.literal(1),
  userId: z.string().min(1),
  accountId: z.string().min(1),
  accessToken: z.string().min(1),
  refreshToken: z.string().nullable(),
  expiresAt: z.string().min(1),
  refreshTokenExpiresAt: z.string().nullable(),
  scopes: z.array(z.string()),
  memberUrn: z.string().nullable(),
  currentOrganisationUrn: z.string().nullable(),
  organisations: z
    .array(z.object({ urn: z.string().regex(LINKEDIN_ORGANISATION_URN_PATTERN), name: z.string().min(1) }))
    .min(1),
});

const encryptedSchema = z.object({
  ciphertext: z.string().min(1),
  iv: z.string().min(1),
  tag: z.string().min(1),
  keyVersion: z.number().int().positive(),
});

export type LinkedInChoicePayload = z.infer<typeof payloadSchema>;

export interface PendingLinkedInChoice {
  rowId: string;
  payload: LinkedInChoicePayload;
}

export type ReadLinkedInChoiceResult =
  | { ok: true; choice: PendingLinkedInChoice }
  | { ok: false; reason: LinkedInChoiceFailure };

interface ChoiceRow {
  id: string;
  account_id: string | null;
  auth_code: string | null;
  used_at: string | null;
  expires_at: string | null;
  created_by: string | null;
}

export async function createLinkedInChoice(
  supabase: SupabaseClient,
  input: Omit<LinkedInChoicePayload, 'version'>,
): Promise<string> {
  const payload = payloadSchema.parse({ version: 1, ...input });
  const token = randomBytes(32).toString('base64url');

  const { error } = await supabase.from('oauth_states').insert({
    state: token,
    provider: LINKEDIN_PROVIDER,
    account_id: payload.accountId,
    created_by: payload.userId,
    redirect_to: LINKEDIN_ORGANISATION_CHOICE_PATH,
    auth_code: JSON.stringify(encrypt(JSON.stringify(payload))),
    expires_at: new Date(Date.now() + LINKEDIN_CHOICE_TTL_MS).toISOString(),
  });
  if (error) throw new Error(`Could not store the company page choice: ${error.message}`);
  return token;
}

export async function readLinkedInChoice(
  supabase: SupabaseClient,
  { token, userId, ownedAccountIds }: { token: string; userId: string; ownedAccountIds: string[] },
): Promise<ReadLinkedInChoiceResult> {
  const refuse = (reason: LinkedInChoiceFailure): ReadLinkedInChoiceResult => ({ ok: false, reason });
  if (!TOKEN_PATTERN.test(token) || !ownedAccountIds.length) return refuse('not_found');

  const { data, error } = await supabase
    .from('oauth_states')
    .select('id, account_id, auth_code, used_at, expires_at, created_by')
    .eq('state', token)
    .eq('provider', LINKEDIN_PROVIDER)
    .eq('redirect_to', LINKEDIN_ORGANISATION_CHOICE_PATH)
    .in('account_id', ownedAccountIds)
    .maybeSingle<ChoiceRow>();

  if (error) return refuse('lookup_failed');
  if (!data) return refuse('not_found');
  if (data.used_at) return refuse('used');
  if (!data.account_id) return refuse('invalid');

  if (!data.expires_at || new Date(data.expires_at).getTime() <= Date.now()) {
    // Expired: drop the encrypted tokens now rather than leaving them for the retention cron.
    if (data.auth_code) {
      const { error: dropError } = await supabase
        .from('oauth_states')
        .update({ auth_code: null })
        .eq('id', data.id)
        .eq('account_id', data.account_id)
        .is('used_at', null);
      if (dropError) logger.warn('could not clear an expired company page choice', { accountId: data.account_id });
    }
    return refuse('expired');
  }

  if (!data.auth_code) return refuse('invalid');
  const payload = openPayload(data.auth_code);
  if (!payload) return refuse('invalid');
  if (data.created_by !== userId || payload.userId !== userId || payload.accountId !== data.account_id) {
    return refuse('forbidden');
  }
  return { ok: true, choice: { rowId: data.id, payload } };
}

/**
 * Marks the choice used and drops its payload in one conditional update. True
 * only for the one request that wins. Also how a refused choice is discarded.
 */
export async function claimLinkedInChoice(supabase: SupabaseClient, choice: PendingLinkedInChoice): Promise<boolean> {
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from('oauth_states')
    .update({ used_at: now, auth_code: null })
    .eq('id', choice.rowId)
    .eq('account_id', choice.payload.accountId)
    .eq('created_by', choice.payload.userId)
    .is('used_at', null)
    .gt('expires_at', now)
    .select('id');
  if (error) throw new Error(`Could not claim the company page choice: ${error.message}`);
  return Array.isArray(data) && data.length === 1;
}

function openPayload(sealed: string): LinkedInChoicePayload | null {
  try {
    const encrypted = encryptedSchema.parse(JSON.parse(sealed));
    const parsed = payloadSchema.safeParse(JSON.parse(decrypt(encrypted)));
    return parsed.success ? parsed.data : null;
  } catch {
    // Wrong key, tampered ciphertext or malformed JSON: never trusted.
    return null;
  }
}
