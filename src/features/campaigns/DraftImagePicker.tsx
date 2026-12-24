'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

import { useToast } from '@/components/providers/toast-provider';
import { PagedImageChoices } from '@/features/library/paged-image-choices';
import { setCampaignImage } from '@/app/(app)/campaigns/[id]/lifecycle-actions';

interface DraftImagePickerProps {
  campaignId: string;
}

export function DraftImagePicker({ campaignId }: DraftImagePickerProps) {
  const toast = useToast();
  const router = useRouter();
  const [imageId, setImageId] = useState('');
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      const result = await setCampaignImage(campaignId, imageId);
      if (result.success) toast.success('Image added');
      else toast.error('Image not added', { description: result.error });
      router.refresh();
    } catch {
      toast.error('Image not added', { description: 'Something went wrong. Try again.' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-start">
      <div className="min-w-0 flex-1">
        <PagedImageChoices selectedId={imageId} onPick={(asset) => setImageId(asset.id)} />
      </div>
      <button
        type="button"
        onClick={save}
        disabled={!imageId || saving}
        className="min-h-11 rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-60"
        style={{ backgroundColor: 'var(--c-orange)', color: 'white' }}
      >
        {saving ? 'Adding…' : 'Use this image'}
      </button>
    </div>
  );
}
