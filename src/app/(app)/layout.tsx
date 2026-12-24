import { Fragment, ReactNode } from 'react';
import Link from 'next/link';
import { redirect, unstable_rethrow } from 'next/navigation';

import { SignInRedirect } from '@/components/auth/sign-in-redirect';
import { AppShell } from '@/components/layout/app-shell';
import { AppProviders } from '@/components/providers/app-providers';
import { getBillingNotice, type BillingNotice } from "@/lib/billing/notice";
import { BILLING_SETUP_PATH } from "@/lib/billing/setup-redirect";
import { createServiceSupabaseClient } from "@/lib/supabase/service";
import { ConnectionHealthToast } from '@/features/connections/connection-toast';
import { signOut } from '@/lib/auth/actions';
import { getCurrentUser } from '@/lib/auth/server';
import { getConnectionHealthSummaries } from '@/lib/connections/health';
import { getUnreadNotificationCount } from '@/lib/planner/notifications';
import { INVITATIONS_PATH, listPendingInvitationsForUser, type PendingInvitation } from '@/lib/team/invitations';
import type { ConnectionHealthSummary } from '@/types/providers';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('app-layout');

interface AppLayoutProps {
  children: ReactNode;
}

/**
 * Protected layout for all (app)/* routes.
 * Gets the current user and sends a signed-out visitor to sign in, then back.
 * Adds the app providers, with the user for client-side access.
 * Fetches connection health for sidebar dots and login toast (D-01, D-03).
 */
export default async function AppLayout({ children }: AppLayoutProps) {
  const user = await getCurrentUser();

  // Not signed in: nothing of the app is rendered, and the browser carries the
  // page asked for to the sign-in form.
  if (!user) {
    return <SignInRedirect />;
  }

  // Authenticated but with no accessible brand -> dedicated empty state, not
  // the brand-scoped shell (whose queries all assume an active brand).
  if (!user.activeAccountId) {
    redirect('/no-access');
  }

  // Fetch connection health for sidebar dots and toast; a failure is logged.
  let healthSummaries: ConnectionHealthSummary[] = [];
  try {
    healthSummaries = await getConnectionHealthSummaries();
  } catch (error) {
    // A sign-in redirect still goes through; anything else falls back silently.
    unstable_rethrow(error);
    // No health dots or toast; the failure is logged.
    logger.error('connection health could not be read', toLoggableError(error));
  }

  // Billing banner (only when enforcement is on). A lookup failure shows no
  // banner; every guarded action still re-checks and fails closed on its own.
  let billingNotice: BillingNotice | null = null;
  try {
    billingNotice = await getBillingNotice(createServiceSupabaseClient(), user.activeAccountId, user.role === "owner");
  } catch (error) {
    logger.error("entitlement lookup failed", toLoggableError(error));
  }

  // Unread notification count for the sidebar badge. A failure shows 0 and is logged.
  let notificationCount = 0;
  try {
    notificationCount = await getUnreadNotificationCount();
  } catch (error) {
    unstable_rethrow(error);
    logger.error('unread notification count could not be read', toLoggableError(error));
  }

  // Team invitations waiting for this person (spec §4.6). A convenience
  // banner only: /invitations shows its own error if the lookup fails.
  let pendingInvitations: PendingInvitation[] = [];
  try {
    pendingInvitations = await listPendingInvitationsForUser(createServiceSupabaseClient(), user.id);
  } catch (error) {
    logger.error("team invitations lookup failed", toLoggableError(error));
  }

  return (
    <AppProviders user={user}>
      <AppShell
        healthSummaries={healthSummaries}
        notificationCount={notificationCount}
        signOutAction={signOut}
      >
        {billingNotice ? (
          <div
            role="status"
            className="mb-4 rounded-[var(--r-md)] p-3 text-sm font-medium"
            style={{ backgroundColor: "var(--c-claret-soft)", color: "var(--c-claret)" }}
          >
            {billingNotice.message}
            {billingNotice.billingLink ? (
              <>
                {" "}
                <Link href={BILLING_SETUP_PATH} className="inline-flex min-h-11 items-center underline">
                  Go to Billing
                </Link>
              </>
            ) : null}
          </div>
        ) : null}
        {pendingInvitations.length > 0 ? (
          <div
            role="status"
            className="mb-4 rounded-[var(--r-md)] p-3 text-sm"
            style={{ backgroundColor: "var(--c-orange-soft)", color: "var(--c-ink)" }}
          >
            {pendingInvitations.length === 1
              ? `You have been invited to join ${pendingInvitations[0].brandName}. `
              : `You have been invited to join ${pendingInvitations.length} brands. `}
            <Link href={INVITATIONS_PATH} className="font-medium underline">
              {pendingInvitations.length === 1 ? "View the invitation" : "View the invitations"}
            </Link>
          </div>
        ) : null}
        {/* A new brand starts every screen afresh, so no form keeps another brand's values. */}
        <Fragment key={user.activeAccountId}>{children}</Fragment>
      </AppShell>
      <ConnectionHealthToast summaries={healthSummaries} />
    </AppProviders>
  );
}
