import { describe, expect, it, vi } from 'vitest';

const listMediaAssets = vi.hoisted(() => vi.fn());

vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => ({ accountId: 'acc-1' }) }));
vi.mock('@/lib/library/data', () => ({ listMediaAssets }));

import { listHiddenMediaAssets } from '@/app/(app)/library/actions';

describe('listHiddenMediaAssets', () => {
  it('fails when the pictures cannot be read, never answers that nothing is hidden', async () => {
    listMediaAssets.mockRejectedValue(new Error('database unavailable'));

    await expect(listHiddenMediaAssets()).rejects.toThrow('database unavailable');
    expect(listMediaAssets).toHaveBeenCalledWith(expect.objectContaining({ hiddenOnly: true }));
  });
});
