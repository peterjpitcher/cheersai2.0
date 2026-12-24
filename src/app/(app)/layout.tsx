import { Fragment, ReactNode, Suspense } from 'react';
import { redirect } from 'next/navigation';

import { SignInRedirect } from '@/components/auth/sign-in-redirect';
import { BillingBanner, ConnectionNotice, InvitationsBanner, UnreadBell } from '@/components/layout/app-notices';
import { AppShell } from '@/components/layout/app-shell';
import { NotificationBell } from '@/components/layout/notification-bell';
import { AppProviders } from '@/components/providers/app-providers';
import { signOut } from '@/lib/auth/actions';
import { getCurrentUser } from '@/lib/auth/server';

interface AppLayoutProps {
  children: ReactNode;
}

/**
 * Protected layout for all (app)/* routes.
 * Gets the current user and sends a signed-out visitor to sign in, then back.
 * Adds the app providers, with the user for client-side access.
 * Only that check holds the page up: the notices around the screen are looked
 * up side by side and stream in as each is ready.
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

  return (
    <AppProviders user={user}>
      <AppShell
        notificationBell={
          <Suspense key={user.activeAccountId} fallback={<NotificationBell />}>
            <UnreadBell />
          </Suspense>
        }
        signOutAction={signOut}
      >
        <Suspense fallback={null}>
          <BillingBanner accountId={user.activeAccountId} isOwner={user.role === 'owner'} />
        </Suspense>
        <Suspense fallback={null}>
          <InvitationsBanner userId={user.id} />
        </Suspense>
        <Suspense fallback={null}>
          <ConnectionNotice />
        </Suspense>
        {/* A new brand starts every screen afresh, so no form keeps another brand's values. */}
        <Fragment key={user.activeAccountId}>{children}</Fragment>
      </AppShell>
    </AppProviders>
  );
}
