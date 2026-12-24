import { beforeEach, describe, expect, it, vi } from 'vitest';

// A sign-in service that cannot answer is not the same as being signed out:
// it throws a service error, and never returns a user.

const mockGetUser = vi.fn();
vi.mock('@/lib/supabase/server', () => ({
  createServerSupabaseClient: vi.fn(async () => ({ auth: { getUser: mockGetUser } })),
}));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: vi.fn(() => ({})) }));
vi.mock('next/headers', () => ({ cookies: vi.fn(async () => ({ get: vi.fn() })) }));

const { getCurrentUser } = await import('@/lib/auth/server');

const fail = (error: Record<string, unknown>) => mockGetUser.mockResolvedValue({ data: { user: null }, error });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('getCurrentUser when sign-in cannot be checked', () => {
  it.each([
    ['a network failure', { name: 'AuthRetryableFetchError', status: 0, message: 'fetch failed' }],
    ['a server fault', { name: 'AuthApiError', status: 503, message: 'service unavailable' }],
    ['a rate limit', { name: 'AuthApiError', status: 429, message: 'too many requests' }],
  ])('throws on %s', async (_, error) => {
    fail(error);
    await expect(getCurrentUser()).rejects.toMatchObject({ name: 'AuthDependencyError' });
  });

  it('throws when the check itself throws', async () => {
    mockGetUser.mockRejectedValue(new Error('socket hang up'));
    await expect(getCurrentUser()).rejects.toMatchObject({ name: 'AuthDependencyError' });
  });

  it.each([
    ['no session', { name: 'AuthSessionMissingError', status: 400, message: 'Auth session missing!' }],
    ['an invalid token', { name: 'AuthApiError', status: 403, code: 'bad_jwt', message: 'invalid JWT' }],
    ['a deleted login', { name: 'AuthApiError', status: 403, code: 'user_not_found', message: 'User not found' }],
    ['a used refresh token', { name: 'AuthApiError', status: 400, code: 'refresh_token_already_used', message: 'Invalid Refresh Token' }],
  ])('reads %s as signed out', async (_, error) => {
    fail(error);
    await expect(getCurrentUser()).resolves.toBeNull();
  });
});
