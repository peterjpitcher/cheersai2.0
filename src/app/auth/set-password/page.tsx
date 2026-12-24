import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { AuthCard } from '@/components/auth/auth-card';
import { mayChoosePassword } from '@/lib/auth/password-link';
import { createServerSupabaseClient } from '@/lib/supabase/server';

import { SetPasswordForm } from './set-password-form';

export const metadata: Metadata = { title: 'Choose a password | Cheers' };

/**
 * Landing page after an invite or password reset link. The person pressed
 * "Confirm and continue" on `/auth/confirm`, which verified the link and signed
 * them in, so a missing session here means the link expired or the session was lost.
 */
export default async function SetPasswordPage() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect('/login?error=link_expired');
  }

  // Everyone who did not just arrive from an email link changes their password
  // in Settings. A redraw after an action is left alone: saving ends the marker,
  // and the action checks it for itself.
  if (!(await headers()).get('next-action') && !(await mayChoosePassword(user.id))) {
    redirect('/settings');
  }

  return (
    <AuthCard title="Choose your password" description={`For ${user.email ?? 'your account'}. Use at least 12 characters.`}>
      <SetPasswordForm />
    </AuthCard>
  );
}
