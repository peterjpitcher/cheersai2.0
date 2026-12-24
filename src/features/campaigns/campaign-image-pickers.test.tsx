// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CampaignTree } from '@/features/campaigns/CampaignTree';
import { DraftImagePicker } from '@/features/campaigns/DraftImagePicker';
import type { AiCampaignPayload } from '@/types/campaigns';

const actions = vi.hoisted(() => ({ loadMediaPage: vi.fn(), setCampaignImage: vi.fn() }));

vi.mock('@/app/(app)/library/actions', () => ({ loadMediaPage: actions.loadMediaPage }));
vi.mock('@/app/(app)/campaigns/[id]/lifecycle-actions', () => ({ setCampaignImage: actions.setCampaignImage }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/components/providers/toast-provider', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/features/campaigns/AdPreview', () => ({ AdPreview: () => null }));

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  actions.setCampaignImage.mockResolvedValue({ success: true });
  const asset = (id: string) => ({
    id,
    fileName: `${id}.jpg`,
    mediaType: 'image',
    tags: [],
    uploadedAt: '2026-12-01T10:00:00.000Z',
    aspectClass: 'square',
    previewUrl: `https://files.example/${id}.jpg`,
    thumbnailUrl: `https://files.example/${id}-small.jpg`,
  });
  actions.loadMediaPage.mockImplementation(async ({ cursor }: { cursor: unknown }) =>
    cursor
      ? { items: [asset('older')], total: 2, nextCursor: null }
      : { items: [asset('newest')], total: 2, nextCursor: { before: '2026-12-01T10:00:00.000Z', seen: [] } },
  );
});

const payload = {
  objective: 'OUTCOME_SALES',
  rationale: 'r',
  campaign_name: 'c',
  special_ad_category: 'NONE',
  ad_sets: [
    {
      name: 'Set one',
      phase_label: 'Push',
      phase_start: '2026-12-01',
      phase_end: null,
      audience_description: 'Locals',
      targeting: {},
      placements: 'AUTO',
      optimisation_goal: 'OFFSITE_CONVERSIONS',
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
      ads: [{ name: 'Variation 1', headline: 'h', primary_text: 'p', description: 'd', cta: 'BOOK_NOW', creative_brief: 'b', angle: 'a' }],
    },
  ],
} as unknown as AiCampaignPayload;

const pickOlder = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
  fireEvent.click(await screen.findByRole('button', { name: 'older.jpg' }));
};

describe('choosing a picture for an ad', () => {
  it.each([
    ['ad set', 'Push', 'Set image for all variations'],
    ['ad', 'Variation 1', 'Pick creative from library'],
  ])('reaches a picture on a later page for an %s', async (level, node, opener) => {
    const onChange = vi.fn();
    render(<CampaignTree payload={payload} onChange={onChange} />);
    fireEvent.click(screen.getAllByText(node)[0]!);
    fireEvent.click(screen.getByRole('button', { name: opener }));

    await pickOlder();

    const [next] = onChange.mock.calls.at(-1)!;
    expect(next.ad_sets[0]).toMatchObject(
      level === 'ad'
        ? { ads: [{ media_asset_id: 'older', image_url: 'https://files.example/older.jpg' }] }
        : { adset_media_asset_id: 'older', adset_image_url: 'https://files.example/older.jpg' },
    );
    expect(actions.loadMediaPage.mock.calls[0]![0].filter).toEqual({
      type: 'image',
      shape: 'square',
      excludeTags: ['Tournament'],
    });
  });

  it('reaches a picture on a later page for a saved draft', async () => {
    render(<DraftImagePicker campaignId="camp-1" />);

    await pickOlder();
    fireEvent.click(screen.getByRole('button', { name: 'Use this image' }));

    await waitFor(() => expect(actions.setCampaignImage).toHaveBeenCalledWith('camp-1', 'older'));
  });
});
