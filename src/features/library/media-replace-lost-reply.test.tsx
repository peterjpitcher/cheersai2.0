// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MediaReplaceButton } from '@/features/library/media-replace-button';
import type { MediaAssetSummary } from '@/lib/library/data';

const actions = vi.hoisted(() => ({
  requestMediaUpload: vi.fn(),
  finaliseMediaUpload: vi.fn(),
  discardMediaUpload: vi.fn(),
  replaceMediaAssetEverywhere: vi.fn(),
}));

vi.mock('@/app/(app)/library/actions', () => actions);
vi.mock('@/lib/library/client-derivatives', () => ({
  generateImageDerivatives: async () => ({ aspectClass: 'square', blobs: {} }),
}));
vi.mock('@/lib/library/put-file', () => ({ putFile: async () => undefined }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/components/providers/auth-provider', () => ({ useAuth: () => null }));
vi.mock('@/components/providers/toast-provider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('replacing a picture when the reply to the save is lost', () => {
  it('uses the saved picture on the next try rather than sending it again', async () => {
    actions.requestMediaUpload.mockResolvedValue({ assetId: 'new', uploadUrl: 'u', storagePath: 'brand/new/a.jpg' });
    actions.finaliseMediaUpload.mockRejectedValue(new Error('network'));
    actions.discardMediaUpload.mockRejectedValueOnce(new Error('offline'));
    actions.discardMediaUpload.mockResolvedValue({ removed: false, saved: { id: 'new', fileName: 'a.jpg' } });
    actions.replaceMediaAssetEverywhere.mockResolvedValue({ counts: {}, hidden: true, remainingReferences: 0 });
    const asset = { id: 'old', fileName: 'old.jpg', mediaType: 'image', tags: [] } as unknown as MediaAssetSummary;
    render(<MediaReplaceButton asset={asset} />);

    fireEvent.click(screen.getByRole('button', { name: 'Replace image for old.jpg' }));
    fireEvent.change(screen.getByLabelText('Replacement image for old.jpg'), {
      target: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    await waitFor(() =>
      expect(actions.replaceMediaAssetEverywhere).toHaveBeenCalledWith({ oldAssetId: 'old', newAssetId: 'new' }),
    );
    expect(actions.requestMediaUpload).toHaveBeenCalledTimes(1);
  });
});
