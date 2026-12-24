// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HiddenMediaPanel } from '@/features/library/hidden-media-panel';
import { MediaAssetGridClient } from '@/features/library/media-asset-grid-client';
import { MEDIA_RESTORED } from '@/features/library/use-media-pages';
import type { MediaAssetSummary } from '@/lib/library/data';

const actions = vi.hoisted(() => ({
  loadMediaPage: vi.fn(),
  listHiddenMediaAssets: vi.fn(),
  unhideMediaAssets: vi.fn(),
}));

vi.mock('@/app/(app)/library/actions', () => actions);
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/components/providers/auth-provider', () => ({ useAuth: () => null }));
vi.mock('@/components/providers/toast-provider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));
vi.mock('@/features/library/media-asset-editor', () => ({ MediaAssetEditor: () => null }));
vi.mock('@/features/library/media-replace-button', () => ({ MediaReplaceButton: () => null }));

afterEach(cleanup);
beforeEach(() => vi.clearAllMocks());

const asset = (id: string, day: number) =>
  ({
    id,
    fileName: `${id}.jpg`,
    mediaType: 'image',
    tags: [],
    uploadedAt: `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`,
    processedStatus: 'ready',
    derivedVariants: {},
    storagePath: `x/${id}.jpg`,
    previewUrl: `https://files.example/${id}.jpg`,
    previewShape: 'square',
  }) as unknown as MediaAssetSummary;

const shown = () => screen.getAllByRole('img').map((img) => img.getAttribute('alt'));

describe('a picture shown again', () => {
  it('takes its place by upload date, and a later page does not repeat it', async () => {
    const cursor = { before: '2026-12-10T10:00:00.000Z', seen: ['ten'] };
    actions.loadMediaPage.mockResolvedValue({ items: [asset('old', 5), asset('oldest', 1)], total: 5, nextCursor: null });
    render(
      <MediaAssetGridClient
        assets={[asset('newest', 20), asset('ten', 10)]}
        availableTags={[]}
        total={4}
        nextCursor={cursor}
      />,
    );

    act(() => {
      window.dispatchEvent(new CustomEvent(MEDIA_RESTORED, { detail: [asset('middle', 15), asset('old', 5)] }));
    });
    expect(shown()).toEqual(['newest.jpg', 'middle.jpg', 'ten.jpg', 'old.jpg']);

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByAltText('oldest.jpg');
    expect(shown()).toEqual(['newest.jpg', 'middle.jpg', 'ten.jpg', 'old.jpg', 'oldest.jpg']);
  });

  it('is handed to the grid by the hidden pictures list', async () => {
    const heard = vi.fn();
    const listen = (event: Event) => heard((event as CustomEvent<MediaAssetSummary[]>).detail.map((item) => item.id));
    window.addEventListener(MEDIA_RESTORED, listen);
    actions.listHiddenMediaAssets.mockResolvedValue([asset('back', 2)]);
    actions.unhideMediaAssets.mockResolvedValue({ shownIds: ['back'] });
    render(<HiddenMediaPanel />);

    fireEvent.click(screen.getByRole('button', { name: 'Show hidden media' }));
    const show = await screen.findByRole('button', { name: 'Show again' });
    await waitFor(() => expect(show).toBeEnabled());
    fireEvent.click(show);

    await waitFor(() => expect(heard).toHaveBeenCalledWith(['back']));
    window.removeEventListener(MEDIA_RESTORED, listen);
  });
});
