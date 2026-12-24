import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env', () => ({
  env: {
    client: { NEXT_PUBLIC_SITE_URL: 'https://cheers.example.test', NEXT_PUBLIC_FACEBOOK_APP_ID: 'app' },
    server: { FACEBOOK_APP_SECRET: 'secret' },
  },
}));

import { exchangeCodeForUserToken } from '@/lib/connections/token-exchange';

afterEach(() => vi.unstubAllGlobals());

describe('Meta sign-in', () => {
  it('logs why the user id could not be read', async () => {
    const logged: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...args) => {
      logged.push(args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '));
    });
    vi.stubGlobal(
      'fetch',
      vi.fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'short' })))
        .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'long' })))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              data: ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'].map((permission) => ({ permission, status: 'granted' })),
            }),
          ),
        )
        .mockRejectedValue(new Error('graph unreachable')),
    );

    await exchangeCodeForUserToken('facebook', 'code');

    expect(logged).toHaveLength(1);
    for (const line of logged) expect(line).toContain('graph unreachable');
  });
});
