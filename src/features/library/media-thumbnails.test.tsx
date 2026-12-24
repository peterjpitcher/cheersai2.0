// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MediaAssetGridClient } from '@/features/library/media-asset-grid-client';
import { MediaLibraryPickerGrid } from '@/features/library/media-library-picker-grid';
import type { MediaAssetSummary } from '@/lib/library/data';

vi.mock('@/app/(app)/library/actions', () => ({ loadMediaPage: vi.fn().mockRejectedValue(new Error('unused')) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/components/providers/auth-provider', () => ({ useAuth: () => null }));
vi.mock('@/components/providers/toast-provider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));
vi.mock('@/features/library/media-asset-editor', () => ({ MediaAssetEditor: () => null }));
vi.mock('@/features/library/media-replace-button', () => ({ MediaReplaceButton: () => null }));

afterEach(cleanup);

const asset = (id: string, thumbnailUrl?: string) =>
  ({
    id,
    fileName: `${id}.jpg`,
    mediaType: 'image',
    tags: [],
    uploadedAt: '2026-12-01T10:00:00.000Z',
    processedStatus: 'ready',
    derivedVariants: {},
    storagePath: `x/${id}.jpg`,
    previewUrl: `https://files.example/full/${id}.jpg`,
    thumbnailUrl,
    previewShape: 'square',
    aspectClass: 'square',
  }) as MediaAssetSummary;

const assets = [asset('small', 'https://files.example/thumb/small.jpg'), asset('old')];

describe.each([
  ['library grid', () => <MediaAssetGridClient assets={assets} availableTags={[]} />],
  ['picker', () => <MediaLibraryPickerGrid items={assets} />],
])('the %s', (_name, element) => {
  it('shows the small picture, or the picture itself when there is none', () => {
    render(element());

    expect(screen.getByAltText('small.jpg')).toHaveAttribute('src', 'https://files.example/thumb/small.jpg');
    expect(screen.getByAltText('old.jpg')).toHaveAttribute('src', 'https://files.example/full/old.jpg');
  });
});
