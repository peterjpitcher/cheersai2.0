import { describe, expect, it, vi } from 'vitest';

const user = vi.fn();
vi.mock('@/lib/auth/server', () => ({ getCurrentUser: () => user() }));

const { GET } = await import('@/app/api/brand/active/route');

describe('which brand is active', () => {
  it('answers a signed-in person with the brand, uncached', async () => {
    user.mockResolvedValue({ activeAccountId: 'b1' });

    const response = await GET();

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({ accountId: 'b1' });
  });

  it('names no brand when nobody is signed in', async () => {
    user.mockResolvedValue(null);

    const response = await GET();

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ accountId: null });
  });
});
