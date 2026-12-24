import { beforeEach, describe, expect, it, vi } from 'vitest';

const jar = vi.hoisted(() => new Map<string, string>());
const options = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    set: (name: string, value: string, set: unknown) => {
      jar.set(name, value);
      options.current = set;
    },
    delete: (name: string) => jar.delete(name),
  })),
}));
vi.mock('@/env', () => ({ env: { server: { TOKEN_VAULT_KEY: 'ab'.repeat(32) }, client: {} } }));

const { allowPasswordSetting, endPasswordSetting, mayChoosePassword, PASSWORD_LINK_COOKIE } = await import('@/lib/auth/password-link');

beforeEach(() => jar.clear());

describe('the marker left by an email link', () => {
  it('lets that login choose a password for an hour, and is kept from scripts', async () => {
    await allowPasswordSetting('user-1', 1_000);

    expect(await mayChoosePassword('user-1', 2_000)).toBe(true);
    expect(await mayChoosePassword('user-1', 1_000 + 3_600_001)).toBe(false);
    expect(options.current).toMatchObject({ httpOnly: true, maxAge: 3600 });
  });

  it('counts for no other login, and not once altered or ended', async () => {
    await allowPasswordSetting('user-1');
    expect(await mayChoosePassword('user-2')).toBe(false);

    const [id, expires, sent] = (jar.get(PASSWORD_LINK_COOKIE) as string).split('.');
    jar.set(PASSWORD_LINK_COOKIE, `user-2.${expires}.${sent}`);
    expect(await mayChoosePassword('user-2')).toBe(false);
    jar.set(PASSWORD_LINK_COOKIE, `${id}.${Number(expires) + 1}.${sent}`);
    expect(await mayChoosePassword('user-1')).toBe(false);

    await allowPasswordSetting('user-1');
    await endPasswordSetting();
    expect(await mayChoosePassword('user-1')).toBe(false);
  });
});
