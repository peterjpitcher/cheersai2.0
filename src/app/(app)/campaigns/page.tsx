import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';

import { PageHeader } from '@/components/layout/PageHeader';
import { Btn } from '@/components/ui/button';
import { requireAuthContext } from '@/lib/auth/server';
import { isOwner } from '@/lib/auth/roles';
import { CampaignDashboard } from '@/features/campaigns/CampaignDashboard';
import { MetaConversionSetup } from '@/features/campaigns/MetaConversionSetup';
import { MetaBookingsWarning } from '@/features/notifications/meta-bookings-warning';
import { getCampaignDashboard } from './actions';
import { getAdAccountSetupStatus } from '../connections/actions-ads';

export const metadata: Metadata = { title: 'Campaigns | Cheers' };

export default async function CampaignsPage() {
  const [ctx, dashboard, adStatus] = await Promise.all([
    requireAuthContext(),
    getCampaignDashboard(),
    getAdAccountSetupStatus(),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Campaigns"
        description="Meta campaign performance, issues, and optimisation recommendations."
        action={
          adStatus.setupComplete && adStatus.conversionReady ? (
            <Btn asChild className="max-md:min-h-11">
              <Link href="/campaigns/new">New campaign</Link>
            </Btn>
          ) : undefined
        }
      />

      <Suspense fallback={null}>
        <MetaBookingsWarning />
      </Suspense>

      {!adStatus.setupComplete && (
        <div
          className="rounded-xl px-4 py-3 text-sm"
          style={{
            backgroundColor: 'var(--c-orange-soft)',
            borderWidth: 1,
            borderStyle: 'solid',
            borderColor: 'var(--c-orange)',
            color: 'var(--c-ink)',
          }}
        >
          <strong>Meta Ads not connected.</strong>{' '}
          <Link
            href="/connections"
            className="underline font-medium"
            style={{ color: 'var(--c-orange-hi)' }}
          >
            Complete the Meta Ads setup in Connections
          </Link>{' '}
          before creating campaigns.
        </div>
      )}

      {adStatus.setupComplete && !adStatus.conversionReady && (
        <MetaConversionSetup status={adStatus} compact />
      )}

      <CampaignDashboard dashboard={dashboard} isOwner={isOwner(ctx)} />
    </div>
  );
}
