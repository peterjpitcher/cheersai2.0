// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const deleteMediaAsset = vi.hoisted(() => vi.fn(async () => ({ status: 'deleted' })));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/(app)/library/actions', () => ({ deleteMediaAsset, updateMediaAsset: vi.fn() }));
vi.mock('@/components/providers/toast-provider', () => ({ useToast: () => ({ info: vi.fn() }) }));

import { MediaAssetEditor } from '@/features/library/media-asset-editor';

const asset = { id: 'a1', fileName: 'Roast.png', tags: [], mediaType: 'image' };

afterEach(cleanup);

describe('<MediaAssetEditor /> deleting', () => {
  it('asks first, then deletes', async () => {
    render(<MediaAssetEditor asset={asset as never} />);

    fireEvent.click(screen.getByRole('button', { name: /delete/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete this media?' });
    expect(deleteMediaAsset).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteMediaAsset).toHaveBeenCalledWith({ assetId: 'a1' }));
  });
});
