import { beforeEach, describe, expect, it, vi } from 'vitest';

const mayChoose = vi.fn(async () => false);
vi.mock('@/lib/auth/password-link', () => ({ mayChoosePassword: () => mayChoose() }));
const requestHeaders = vi.fn(() => new Headers());
vi.mock('next/headers', () => ({ headers: async () => requestHeaders() }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerSupabaseClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u1', email: 'a@b.test' } } }) } }),
}));
vi.mock('./set-password-form', () => ({ SetPasswordForm: () => null }));

const { default: SetPasswordPage } = await import('./page');

beforeEach(() => {
  mayChoose.mockResolvedValue(false);
  requestHeaders.mockReturnValue(new Headers());
});

describe('/auth/set-password', () => {
  it('sends someone who did not just arrive from an email link to Settings', async () => {
    await expect(SetPasswordPage()).rejects.toThrow('redirect:/settings');
  });

  it('shows the form after an email link, and on the redraw that follows saving', async () => {
    mayChoose.mockResolvedValue(true);
    await expect(SetPasswordPage()).resolves.toBeTruthy();

    mayChoose.mockResolvedValue(false);
    requestHeaders.mockReturnValue(new Headers({ 'next-action': 'abc' }));
    await expect(SetPasswordPage()).resolves.toBeTruthy();
  });
});
