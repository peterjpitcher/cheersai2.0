// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MediaAssetGridClient } from '@/features/library/media-asset-grid-client';
import type { MediaAssetSummary } from '@/lib/library/data';

const actions = vi.hoisted(() => ({ requestMediaUpload: vi.fn() }));

vi.mock('@/app/(app)/library/actions', () => actions);
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/components/providers/auth-provider', () => ({ useAuth: () => null }));
vi.mock('@/components/providers/toast-provider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));
vi.mock('@/features/library/media-asset-editor', () => ({ MediaAssetEditor: () => null }));
vi.mock('@/features/library/media-replace-button', () => ({ MediaReplaceButton: () => null }));

afterEach(cleanup);

const asset = {
  id: 'a1',
  fileName: 'roast.jpg',
  mediaType: 'image',
  tags: [],
  uploadedAt: '2026-12-01T10:00:00.000Z',
  processedStatus: 'ready',
  derivedVariants: { story: 's', square: 'q', landscape: 'l' },
  storagePath: 'x/roast.jpg',
} as unknown as MediaAssetSummary;

describe('<MediaAssetGridClient />', () => {
  it('offers an upload button when the library is empty', () => {
    render(<MediaAssetGridClient assets={[]} availableTags={[]} />);

    expect(screen.getByRole('button', { name: /Upload images/ })).toHaveTextContent('Up to 5 MB each');
    expect(screen.getByLabelText('Upload images', { selector: 'input' })).toHaveAttribute('type', 'file');
  });

  it('says why a file over the limit was not uploaded', async () => {
    render(<MediaAssetGridClient assets={[]} availableTags={[]} />);
    const file = new File(['x'], 'big.jpg', { type: 'image/jpeg' });
    Object.defineProperty(file, 'size', { value: 6 * 1024 * 1024 });

    fireEvent.change(screen.getByLabelText('Upload images', { selector: 'input' }), { target: { files: [file] } });

    expect(await screen.findByText('File is 6.0 MB. The limit is 5 MB.')).toBeInTheDocument();
    expect(actions.requestMediaUpload).not.toHaveBeenCalled();
  });

  it('does not claim an image has been used because it has several sizes', () => {
    render(<MediaAssetGridClient assets={[asset]} availableTags={[]} />);

    expect(screen.queryByText(/^Used /)).toBeNull();
    expect(screen.getByRole('button', { name: /Upload images/ })).toBeInTheDocument();
  });
});
