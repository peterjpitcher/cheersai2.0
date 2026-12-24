'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

import { useToast } from '@/components/providers/toast-provider';
import { setCampaignImage } from '@/app/(app)/campaigns/[id]/lifecycle-actions';

interface DraftImagePickerProps {
  campaignId: string;
  images: Array<{ id: string; fileName: string }>;
}

export function DraftImagePicker({ campaignId, images }: DraftImagePickerProps) {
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
    <div className="mt-2 flex flex-col gap-2 sm:flex-row">
      <select
        aria-label="Image from your library"
        value={imageId}
        onChange={(e) => setImageId(e.target.value)}
        className="min-h-11 min-w-0 px-3 py-2 text-base sm:text-sm"
        style={{ borderRadius: 'var(--r-md)', border: '1px solid var(--c-line)', backgroundColor: 'var(--c-card)' }}
      >
        <option value="">Choose an image from your library</option>
        {images.map((image) => (
          <option key={image.id} value={image.id}>{image.fileName}</option>
        ))}
      </select>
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
