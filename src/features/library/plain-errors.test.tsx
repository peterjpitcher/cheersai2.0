// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** The owner reads the reason an action returned, and never the text of a thrown one. */
const actions = vi.hoisted(() => ({
  deleteMediaAsset: vi.fn(),
  updateMediaAsset: vi.fn(),
  requestMediaUpload: vi.fn(),
  finaliseMediaUpload: vi.fn(),
  replaceMediaAssetEverywhere: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }), unstable_rethrow: () => {} }));
vi.mock('@/app/(app)/library/actions', () => actions);
vi.mock('@/lib/library/client-derivatives', () => ({
  generateImageDerivatives: async () => ({ aspectClass: 'square', blobs: {} }),
}));
vi.mock('@/components/providers/toast-provider', () => ({ useToast: () => ({ info: vi.fn(), success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/components/providers/auth-provider', () => ({ useAuth: () => null }));

import { MediaAssetEditor } from '@/features/library/media-asset-editor';
import { MediaReplaceButton } from '@/features/library/media-replace-button';

const asset = { id: 'a1', fileName: 'Roast.png', tags: [], mediaType: 'image' };
const REDACTED = 'An error occurred in the Server Components render.';

afterEach(() => cleanup());

describe('library errors', () => {
  it('shows fixed words when deleting throws', async () => {
    actions.deleteMediaAsset.mockRejectedValue(new Error(REDACTED));
    render(<MediaAssetEditor asset={asset as never} />);

    fireEvent.click(screen.getByRole('button', { name: /delete/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete this media?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText('We could not delete that image. Please try again.')).toBeTruthy();
    expect(screen.queryByText(REDACTED)).toBeNull();
  });

  it('shows the reason a replacement upload was refused', async () => {
    actions.requestMediaUpload.mockResolvedValue({ error: 'Only images up to 5 MB can be uploaded.' });
    render(<MediaReplaceButton asset={asset as never} />);

    fireEvent.click(screen.getByRole('button', { name: /replace image for/i }));
    const input = document.querySelector('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [new File(['x'], 'new.png', { type: 'image/png' })] } });

    expect(await screen.findByText('Only images up to 5 MB can be uploaded.')).toBeTruthy();
  });
});
