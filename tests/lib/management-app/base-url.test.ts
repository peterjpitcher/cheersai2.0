import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function load(extra: string) {
  vi.resetModules();
  vi.stubEnv('MANAGEMENT_APP_ALLOWED_ORIGINS', extra);
  return {
    ...(await import('@/lib/management-app/base-url')),
    ...(await import('@/lib/management-app/client')),
  };
}

describe('management app address', () => {
  it.each(['', 'not a url, http://plain.test'])('always allows the default origin when the extra list is %j', async (extra) => {
    const { checkManagementBaseUrl } = await load(extra);
    expect(checkManagementBaseUrl('https://management.orangejelly.co.uk/')?.baseUrl).toBe('https://management.orangejelly.co.uk');
    expect(checkManagementBaseUrl('http://plain.test')).toBeNull();
    expect(checkManagementBaseUrl('https://management.example.com')).toBeNull();
  });

  it('adds the extra origins', async () => {
    const { checkManagementBaseUrl } = await load('https://staging.example.test');
    expect(checkManagementBaseUrl('https://staging.example.test')?.origin).toBe('https://staging.example.test');
  });

  it('never sends the key to an address that is not allowed, whatever the caller stored', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { listManagementMenuSpecials } = await load('');
    await expect(
      listManagementMenuSpecials({ baseUrl: 'https://other.test', apiKey: 'key' }),
    ).rejects.toThrow('not an allowed');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses to follow a redirect', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ data: { specials: [] } }));
    vi.stubGlobal('fetch', fetchMock);
    const { listManagementMenuSpecials } = await load('');
    await listManagementMenuSpecials({ baseUrl: 'https://management.orangejelly.co.uk', apiKey: 'key' });
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });
  });
});
