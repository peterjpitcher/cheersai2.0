import { describe, expect, it, vi } from 'vitest';

const read = vi.fn();

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: vi.fn() }));
vi.mock('@/lib/link-in-bio/profile', () => ({ getLinkInBioProfileWithTiles: () => read() }));

const { getProfileWithTiles } = await import('@/app/actions/link-in-bio');

describe('reading the link page for the editor', () => {
  it('returns the failure, never an empty page', async () => {
    read.mockRejectedValue(new Error('database unreachable'));
    const result = await getProfileWithTiles();
    expect(result.data).toBeUndefined();
    expect(result.error).toMatch(/could not be loaded/i);
  });

  it('returns the page when the read works', async () => {
    read.mockResolvedValue({ profile: null, tiles: [] });
    await expect(getProfileWithTiles()).resolves.toEqual({ data: { profile: null, tiles: [] } });
  });
});
