'use client';

import { useState } from 'react';
import { Trash2 } from 'lucide-react';

import { useToast } from '@/components/providers/toast-provider';
import { deleteCampaign } from '@/app/(app)/campaigns/actions';

interface DeleteCampaignButtonProps {
  campaignId: string;
  campaignName: string;
}

export function DeleteCampaignButton({ campaignId, campaignName }: DeleteCampaignButtonProps) {
  const [isPending, setIsPending] = useState(false);
  const toast = useToast();

  async function handleDelete() {
    if (!confirm(`Delete "${campaignName}"? Any ads it has on Meta are paused first, then it is removed from this list.`)) return;

    setIsPending(true);
    try {
      const result = await deleteCampaign(campaignId);
      if ('error' in result) {
        toast.error(result.error);
      } else {
        toast.success('Campaign deleted');
      }
    } catch {
      toast.error('The campaign was not deleted. Try again.');
    } finally {
      setIsPending(false);
    }
  }

  return (
    <button
      type="button"
      onClick={handleDelete}
      disabled={isPending}
      aria-label={`Delete campaign ${campaignName}`}
      className="inline-flex h-11 w-11 items-center justify-center transition-colors disabled:opacity-50"
      style={{ color: 'var(--c-ink-4)' }}
      onMouseEnter={(e) => { e.currentTarget.style.color = 'var(--c-claret)'; }}
      onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--c-ink-4)'; }}
    >
      <Trash2 className="h-4 w-4" />
    </button>
  );
}
