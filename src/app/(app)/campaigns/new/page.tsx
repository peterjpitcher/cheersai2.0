import { isOwner } from '@/lib/auth/roles';
import { requireAuthContext } from '@/lib/auth/server';
import { listMediaAssets } from '@/lib/library/data';
import { PageHeader } from '@/components/layout/PageHeader';
import { CampaignBriefForm } from '@/features/campaigns/CampaignBriefForm';

export default async function NewCampaignPage() {
  const ctx = await requireAuthContext();
  const mediaLibrary = await listMediaAssets({ excludeTags: ["Tournament"] });

  return (
    <div className="flex flex-col gap-6 font-sans">
      <PageHeader
        title="New Campaign"
        description="Describe your goal and let AI build your campaign strategy."
      />

      <div className="rounded-xl border border-white/20 backdrop-blur-sm shadow-sm p-4 md:p-6" style={{ backgroundColor: 'var(--c-card)' }}>
        <CampaignBriefForm mediaLibrary={mediaLibrary} isOwner={isOwner(ctx)} />
      </div>
    </div>
  );
}
