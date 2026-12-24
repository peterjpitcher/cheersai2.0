import type { Metadata } from 'next';
import { isOwner } from '@/lib/auth/roles';
import { requireAuthContext } from '@/lib/auth/server';
import { PageHeader } from '@/components/layout/PageHeader';
import { CampaignBriefForm } from '@/features/campaigns/CampaignBriefForm';

export const metadata: Metadata = { title: 'New campaign | Cheers' };

export default async function NewCampaignPage() {
  const ctx = await requireAuthContext();

  return (
    <div className="flex flex-col gap-6 font-sans">
      <PageHeader
        title="New campaign"
        description="Describe your goal and let AI build your campaign strategy."
      />

      <div className="rounded-xl border border-white/20 backdrop-blur-sm shadow-sm p-4 md:p-6" style={{ backgroundColor: 'var(--c-card)' }}>
        <CampaignBriefForm isOwner={isOwner(ctx)} />
      </div>
    </div>
  );
}
