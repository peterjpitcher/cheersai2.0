import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GET } from '@/app/api/cron/refresh-platform-tokens/route';

const auth = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());

vi.mock('@/lib/security/cron-auth', () => ({ verifyCronAuth: auth }));
vi.mock('@/lib/connections/pinterest-token', () => ({ refreshPinterestTokensDue: refresh }));
vi.mock('@/lib/connections/pinterest-config', () => ({ pinterestClient: () => ({ clientId: 'id', clientSecret: 'secret' }) }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => ({}) }));

const run = () => GET(new Request('https://example.test/api/cron/refresh-platform-tokens'));

beforeEach(() => {
  vi.clearAllMocks();
  auth.mockReturnValue({ authorised: true });
  refresh.mockResolvedValue({ checked: 1, refreshed: 1, failed: 0 });
});

describe('GET /api/cron/refresh-platform-tokens', () => {
  it('refuses a request without the cron secret', async () => {
    auth.mockReturnValue({ authorised: false, errorStatus: 401, errorMessage: 'Unauthorised' });

    expect((await run()).status).toBe(401);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('refreshes what is due', async () => {
    expect((await run()).status).toBe(200);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('answers 500 when a refresh fails or the run throws', async () => {
    refresh.mockResolvedValueOnce({ checked: 1, refreshed: 0, failed: 1 });
    expect((await run()).status).toBe(500);
    refresh.mockRejectedValueOnce(new Error('database down'));
    expect((await run()).status).toBe(500);
  });
});
