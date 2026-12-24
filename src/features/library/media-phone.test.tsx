// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MediaAttachmentSelector } from '@/features/create/media-attachment-selector';
import { MediaAssetEditor } from '@/features/library/media-asset-editor';
import { MediaAssetGridClient } from '@/features/library/media-asset-grid-client';
import { MediaLibraryPickerGrid } from '@/features/library/media-library-picker-grid';
import { PlannerMediaSwapButton } from '@/features/planner/planner-media-swap-button';
import type { MediaAssetSummary } from '@/lib/library/data';

vi.mock('@/app/(app)/library/actions', () => ({ loadMediaPage: vi.fn(() => new Promise(() => {})) }));
vi.mock('@/app/(app)/planner/actions', () => ({ loadPlannerMediaLibrary: vi.fn(), updatePlannerContentMedia: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock('@/components/providers/auth-provider', () => ({ useAuth: () => null }));
vi.mock('@/components/providers/toast-provider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }),
}));

afterEach(cleanup);

const asset = {
  id: 'a1',
  fileName: 'roast.jpg',
  mediaType: 'image',
  tags: ['roast'],
  uploadedAt: '2026-12-01T10:00:00.000Z',
  processedStatus: 'ready',
  derivedVariants: { story: 's' },
  storagePath: 'x/roast.jpg',
  previewUrl: 'https://files.example/roast.jpg',
  previewShape: 'square',
  aspectClass: 'square',
} as MediaAssetSummary;

/** 44px on a phone, on the control itself or set on its group. */
function expectTappable(element: HTMLElement): void {
  const own = /(^|\s)(max-md:)?(min-h-11|h-11|size-11|min-h-\[220px\])(\s|$)/.test(element.className);
  const group = element.parentElement?.className.includes('[&_button]:min-h-11');
  expect(own || Boolean(group), element.getAttribute('aria-label') ?? element.textContent ?? '').toBe(true);
}

const allButtonsTappable = () =>
  screen
    .getAllByRole('button')
    // The whole tile is one big button.
    .filter((button) => !button.className.includes('inset-0'))
    .forEach(expectTappable);

describe('library controls on a phone', () => {
  it('are at least 44px high in the library', () => {
    render(<MediaAssetGridClient assets={[asset]} availableTags={['roast']} />);

    allButtonsTappable();
    expectTappable(screen.getByRole('checkbox', { name: 'Select roast.jpg' }).closest('label')!);
  });

  it('are at least 44px high in the picker and the media editor', () => {
    render(
      <MediaAttachmentSelector assets={[asset]} selected={[{ assetId: 'a1', mediaType: 'image' }]} onChange={vi.fn()} label="Attachments" />,
    );

    allButtonsTappable();
  });

  it('are at least 44px high in a picker with nothing to select', () => {
    render(<MediaLibraryPickerGrid items={[asset]} />);

    allButtonsTappable();
  });

  it('use 16px text boxes, so an iPhone does not zoom in', () => {
    render(<MediaAssetEditor asset={asset} variant="compact" />);

    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));

    expect(screen.getByRole('textbox').className).toContain('max-md:text-base');
  });

  it('keep the save bar on the bottom edge of the media editor, with nothing under it', () => {
    render(
      <PlannerMediaSwapButton contentId="c-1" initialMedia={[]} placement="feed" initialMediaLibrary={[asset]} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));

    const bar = screen.getByRole('button', { name: 'Save media' }).parentElement!;
    const scroller = bar.closest('.overflow-y-auto')!;

    expect(bar.className).toContain('bottom-0');
    expect(scroller.className).not.toMatch(/(^|\s)(p|pb|py)-\d/);
    expect(scroller.parentElement!.className).toContain('dvh');
  });
});
