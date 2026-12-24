import Link from 'next/link';
import { unstable_rethrow } from 'next/navigation';

import { NotificationBell } from '@/components/layout/notification-bell';
import { ConnectionHealthToast } from '@/features/connections/connection-toast';
import { getBillingNotice, type BillingNotice } from '@/lib/billing/notice';
import { BILLING_SETUP_PATH } from '@/lib/billing/setup-redirect';
import { getConnectionHealthSummaries } from '@/lib/connections/health';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import { getUnreadNotificationCount } from '@/lib/planner/notifications';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { INVITATIONS_PATH, listPendingInvitationsForUser, type PendingInvitation } from '@/lib/team/invitations';
import type { ConnectionHealthSummary } from '@/types/providers';

/**
 * The parts of every signed-in screen that need their own lookup. Each one
 * streams in when it is ready, so none of them holds up the page, and each says
 * so when its lookup fails rather than showing nothing.
 */

const logger = createLogger('app-layout');

function Unchecked({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className="mb-4 text-sm" style={{ color: 'var(--c-ink-2)' }}>
      {children}
    </p>
  );
}

/** The warning shown once per visit when a connection needs attention. */
export async function ConnectionNotice() {
  let summaries: ConnectionHealthSummary[];
  try {
    summaries = await getConnectionHealthSummaries();
  } catch (error) {
    // A sign-in redirect still goes through.
    unstable_rethrow(error);
    logger.error('connection health could not be read', toLoggableError(error));
    return (
      <Unchecked>
        We could not check your connections.{' '}
        <Link href="/connections" className="inline-flex min-h-11 items-center underline">
          Open Connections
        </Link>
      </Unchecked>
    );
  }
  return <ConnectionHealthToast summaries={summaries} />;
}

interface BillingBannerProps {
  accountId: string;
  isOwner: boolean;
}

/** Billing banner (only when enforcement is on). Every guarded action re-checks and fails closed on its own. */
export async function BillingBanner({ accountId, isOwner }: BillingBannerProps) {
  let notice: BillingNotice | null;
  try {
    notice = await getBillingNotice(createServiceSupabaseClient(), accountId, isOwner);
  } catch (error) {
    logger.error('entitlement lookup failed', toLoggableError(error));
    return <Unchecked>We could not check your billing just now.</Unchecked>;
  }
  if (!notice) return null;

  return (
    <div
      role="status"
      className="mb-4 rounded-[var(--r-md)] p-3 text-sm font-medium"
      style={{ backgroundColor: 'var(--c-claret-soft)', color: 'var(--c-claret)' }}
    >
      {notice.message}
      {notice.billingLink ? (
        <>
          {' '}
          <Link href={BILLING_SETUP_PATH} className="inline-flex min-h-11 items-center underline">
            Go to Billing
          </Link>
        </>
      ) : null}
    </div>
  );
}

/** Team invitations waiting for this person. */
export async function InvitationsBanner({ userId }: { userId: string }) {
  let invitations: PendingInvitation[];
  try {
    invitations = await listPendingInvitationsForUser(createServiceSupabaseClient(), userId);
  } catch (error) {
    logger.error('team invitations lookup failed', toLoggableError(error));
    return (
      <Unchecked>
        We could not check for invitations.{' '}
        <Link href={INVITATIONS_PATH} className="inline-flex min-h-11 items-center underline">
          View invitations
        </Link>
      </Unchecked>
    );
  }
  if (invitations.length === 0) return null;

  return (
    <div
      role="status"
      className="mb-4 rounded-[var(--r-md)] p-3 text-sm"
      style={{ backgroundColor: 'var(--c-orange-soft)', color: 'var(--c-ink)' }}
    >
      {invitations.length === 1
        ? `You have been invited to join ${invitations[0].brandName}. `
        : `You have been invited to join ${invitations.length} brands. `}
      <Link href={INVITATIONS_PATH} className="font-medium underline">
        {invitations.length === 1 ? 'View the invitation' : 'View the invitations'}
      </Link>
    </div>
  );
}

/** The notifications bell, with the unread count once it is known. */
export async function UnreadBell() {
  let count: number | null;
  try {
    count = await getUnreadNotificationCount();
  } catch (error) {
    unstable_rethrow(error);
    logger.error('unread notification count could not be read', toLoggableError(error));
    count = null;
  }
  return <NotificationBell count={count} />;
}
