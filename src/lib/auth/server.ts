import { redirect } from 'next/navigation';
import { cache } from 'react';

import { readActiveBrandCookie } from '@/lib/auth/active-brand';
import { assertPageBrand } from '@/lib/auth/brand-guard';
import { AuthDependencyError } from '@/lib/auth/errors';
import { isSuperAdmin, loadBrands, NO_FEATURES, resolveActiveBrand } from '@/lib/auth/membership';
import type { AppUser, AuthContext, BrandSummary } from '@/lib/auth/types';
import { DEFAULT_TIMEZONE } from '@/lib/constants';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

const logger = createLogger('auth');

interface Identity {
  id: string;
  email: string;
  superAdmin: boolean;
  brands: BrandSummary[];
}

/**
 * Who is signed in and which brands they can reach. These are the slow lookups,
 * so React keeps the answer while one page is drawn: the layout, the page and
 * its loaders share it. It is never shared between requests or people, and an
 * action or route handler looks it up afresh every time. The active brand is
 * deliberately not part of it (see getCurrentUser).
 */
const loadIdentity = cache(async (): Promise<Identity | null> => {
  try {
    const supabase = await createServerSupabaseClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError) {
      // No session, or one the service has rejected: not signed in.
      if (isSessionError(authError)) {
        return null;
      }
      throw new AuthDependencyError('sign-in check failed', authError);
    }

    if (!user) {
      return null;
    }

    // Resolve brands via the service-role client. Query errors here throw
    // AuthDependencyError (see catch below) rather than returning null, so an
    // outage is not mistaken for a logout.
    const service = createServiceSupabaseClient();
    const superAdmin = await isSuperAdmin(service, user.id);
    const brands = await loadBrands(service, user.id, superAdmin);

    return { id: user.id, email: user.email ?? '', superAdmin, brands };
  } catch (error) {
    // Next.js throws "Dynamic server usage" during static generation for pages
    // that read cookies()/headers(). This is a control-flow signal -- re-throw.
    if (error instanceof Error && error.message.includes('Dynamic server usage')) {
      throw error;
    }
    // A failure must surface as an error, not a logout.
    const failure = error instanceof AuthDependencyError ? error : new AuthDependencyError('sign-in check failed', error);
    logger.error('could not check who is signed in', toLoggableError(failure.cause ?? failure), { reason: failure.message });
    throw failure;
  }
});

/**
 * Get the current authenticated user (with their brands + active brand), or
 * null if not signed in.
 *
 * Critical: uses getUser() (NOT getSession()) to validate the JWT server-side.
 * See RESEARCH.md Pitfall 2 -- getSession() does not re-validate the JWT.
 *
 * Error taxonomy (multi-brand): a NULL return means "not authenticated". A
 * dependency failure (the sign-in service or a membership, account or admin
 * query) is THROWN as AuthDependencyError so it surfaces as a service error,
 * rather than silently logging an authenticated user out. Neither ever returns a
 * user who has not been checked.
 *
 * The brand cookie is read on every call, so the brand picked is always the one
 * the request holds now.
 */
export async function getCurrentUser(): Promise<AppUser | null> {
  const identity = await loadIdentity();
  if (!identity) return null;

  const active = resolveActiveBrand(identity.brands, await readActiveBrandCookie());

  return {
    id: identity.id,
    email: identity.email,
    accountId: active?.accountId ?? null,
    activeAccountId: active?.accountId ?? null,
    businessName: active?.name ?? null,
    timezone: active?.timezone ?? DEFAULT_TIMEZONE,
    brands: identity.brands,
    isSuperAdmin: identity.superAdmin,
    features: active?.features ?? NO_FEATURES,
    role: active?.role ?? null,
  };
}

/**
 * Require an authenticated user WITH an active brand, redirecting otherwise.
 * Returns an AuthContext with a service-role Supabase client and the verified
 * active brand.
 *
 * Per AUTH-07: server actions must re-verify auth server-side.
 *
 * An action is also refused when its page was showing a different brand
 * (assertPageBrand).
 */
export async function requireAuthContext(): Promise<AuthContext> {
  const user = await getCurrentUser();

  if (!user) {
    redirect('/login');
  }

  // Authenticated but assigned no brand -> a distinct state from "logged out".
  if (!user.activeAccountId) {
    redirect('/no-access');
  }

  await assertPageBrand(user.activeAccountId);

  // Service-role client for writes -- bypasses RLS. Tenant isolation is enforced
  // by the verified active-brand accountId, never a caller-supplied value.
  const supabase = createServiceSupabaseClient();

  return {
    user,
    supabase,
    accountId: user.activeAccountId,
    activeAccountId: user.activeAccountId,
    brands: user.brands,
    isSuperAdmin: user.isSuperAdmin,
    features: user.features,
    // A user with an active brand always has a role in it (loadBrands sets one).
    role: user.role ?? 'member',
  };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function isSessionError(
  error: { name?: string; status?: number; message?: string; code?: string } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.name === 'AuthSessionMissingError') return true;
  if (error.code === 'refresh_token_not_found') return true;
  if (error.code === 'session_not_found') return true;

  // Any other refusal of the session itself. A rate limit (429), a server fault
  // or no answer at all says nothing about whether the person is signed in.
  if (error.status !== undefined && error.status >= 400 && error.status < 500) return error.status !== 429;

  const message = (error.message ?? '').toLowerCase();
  if (message.includes('invalid refresh token')) return true;
  if (message.includes('refresh token not found')) return true;

  return false;
}
