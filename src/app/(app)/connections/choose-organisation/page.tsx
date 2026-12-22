import type { ReactElement } from 'react';

import type { Metadata } from 'next';

import { PageHeader } from '@/components/layout/PageHeader';
import { OrganisationChooser } from '@/features/connections/organisation-chooser';
import { ownedBrandIds } from '@/lib/auth/roles';
import { requireAuthContext } from '@/lib/auth/server';
import { brandHasLinkedIn } from '@/lib/connections/linkedin-access';
import { readLinkedInChoice } from '@/lib/connections/linkedin-choice';
import {
  LINKEDIN_CHOICE_FAILURE_MESSAGES,
  type LinkedInOrganisationChooserState,
} from '@/lib/connections/linkedin-messages';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

export const metadata: Metadata = {
  title: 'Choose your company page | Cheers',
  robots: { index: false, follow: false },
  // The choice reference is in this page's address: never send it to another site.
  referrer: 'same-origin',
};

export const dynamic = 'force-dynamic';

interface ChooseOrganisationProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** The LinkedIn company page chooser, reached from the OAuth callback. Tokens stay on the server. */
export default async function ChooseOrganisation({ searchParams }: ChooseOrganisationProps): Promise<ReactElement> {
  const ctx = await requireAuthContext();
  const params = await searchParams;
  const token = typeof params.choice === 'string' ? params.choice : '';

  const result = await readLinkedInChoice(createServiceSupabaseClient(), {
    token,
    userId: ctx.user.id,
    ownedAccountIds: ownedBrandIds(ctx),
  });

  const state: LinkedInOrganisationChooserState =
    result.ok && brandHasLinkedIn(ctx, result.choice.payload.accountId)
      ? {
          kind: 'choose',
          token,
          options: result.choice.payload.organisations.map((organisation) => ({
            ...organisation,
            connectedNow: organisation.urn === result.choice.payload.currentOrganisationUrn,
          })),
        }
      : { kind: 'unavailable', message: LINKEDIN_CHOICE_FAILURE_MESSAGES[result.ok ? 'not_found' : result.reason] };

  return (
    <div className="flex h-full flex-col gap-6 font-sans">
      <PageHeader title="Choose your company page" />
      <section
        className="max-w-2xl rounded-xl p-4 md:p-6"
        style={{ backgroundColor: 'var(--c-card)', border: '1px solid var(--c-line)', boxShadow: 'var(--sh-sm)' }}
      >
        <OrganisationChooser state={state} />
      </section>
    </div>
  );
}
