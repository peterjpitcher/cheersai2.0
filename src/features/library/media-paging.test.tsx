// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MediaAssetGridClient } from '@/features/library/media-asset-grid-client';
import { MediaLibraryPickerGrid } from '@/features/library/media-library-picker-grid';
import type { MediaAssetSummary } from '@/lib/library/data';

const actions = vi.hoisted(() => ({ loadMediaPage: vi.fn() }));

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

const asset = (id: string, over: Partial<MediaAssetSummary> = {}) =>
  ({
    id,
    fileName: `${id}.jpg`,
    mediaType: 'image',
    tags: [],
    uploadedAt: '2026-12-01T10:00:00.000Z',
    processedStatus: 'ready',
    derivedVariants: {},
    storagePath: `x/${id}.jpg`,
    previewUrl: `https://files.example/${id}.jpg`,
    previewShape: 'square',
    ...over,
  }) as MediaAssetSummary;

const page = (items: MediaAssetSummary[], total: number, more = false) => ({
  items,
  total,
  nextCursor: more ? { before: '2026-12-01T10:00:00.000Z', seen: [] } : null,
  availableTags: ['roast'],
});

describe('the library grid', () => {
  it('shows the true count and loads the next page on request', async () => {
    actions.loadMediaPage.mockResolvedValue(page([asset('older')], 500));
    render(
      <MediaAssetGridClient
        assets={[asset('newest')]}
        availableTags={[]}
        total={500}
        nextCursor={{ before: '2026-12-01T10:00:00.000Z', seen: ['newest'] }}
      />,
    );

    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('500 assets');
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));

    expect(await screen.findByAltText('older.jpg')).toBeInTheDocument();
    expect(screen.getByAltText('newest.jpg')).toBeInTheDocument();
  });

  it('asks the server when a tag is chosen, and says when that fails', async () => {
    actions.loadMediaPage.mockRejectedValue(new Error('down'));
    render(<MediaAssetGridClient assets={[asset('newest')]} availableTags={['roast']} total={1} />);

    fireEvent.click(screen.getByRole('button', { name: '#roast' }));

    await waitFor(() => expect(actions.loadMediaPage).toHaveBeenCalledWith(
      expect.objectContaining({ filter: { tags: ['roast'] } }),
    ));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not load');
    expect(screen.queryByText('Nothing matches these filters.')).toBeNull();
  });
});

describe('the picture picker', () => {
  it('reaches pictures the screen did not pass in, and hands them to the parent', async () => {
    actions.loadMediaPage
      .mockResolvedValueOnce(page([asset('newest')], 2, true))
      .mockResolvedValueOnce(page([asset('older')], 2));
    let held = [asset('newest')];
    const onItemsChange = vi.fn((update) => {
      held = typeof update === 'function' ? update(held) : update;
    });
    render(<MediaLibraryPickerGrid items={held} onItemsChange={onItemsChange} onSelectionChange={vi.fn()} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));

    expect(await screen.findByAltText('older.jpg')).toBeInTheDocument();
    expect(held.map((item) => item.id)).toEqual(['newest', 'older']);
  });

  it('filters by type on the server', async () => {
    actions.loadMediaPage.mockResolvedValue(page([asset('newest')], 1));
    render(<MediaLibraryPickerGrid items={[asset('newest')]} />);

    fireEvent.click(screen.getByRole('button', { name: 'Video' }));

    await waitFor(() => expect(actions.loadMediaPage).toHaveBeenCalledWith(
      expect.objectContaining({ filter: { type: 'video' } }),
    ));
  });
});
