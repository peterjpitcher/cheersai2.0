import crypto from 'node:crypto';

import { cookies } from 'next/headers';

import { env } from '@/env';

/**
 * Choosing a password without the current one is for someone who has just
 * arrived from an invite, sign-up or reset link. Confirming the link leaves a
 * short-lived signed marker for that login, and saving the password ends it.
 */

export const PASSWORD_LINK_COOKIE = 'cheers_password_link';
const LIFE_SECONDS = 60 * 60;

function signature(body: string): Buffer {
  const source = env.server.TOKEN_VAULT_KEY;
  if (!source) throw new Error('TOKEN_VAULT_KEY is missing, so the password link marker cannot be signed.');
  // Its own label keeps this key apart from every other use of the vault key.
  const key = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(source, 'hex'), Buffer.alloc(0), 'cheersai/password-link/v1', 32));
  return crypto.createHmac('sha256', key).update(body).digest();
}

export async function allowPasswordSetting(userId: string, now: number = Date.now()): Promise<void> {
  const body = `${userId}.${now + LIFE_SECONDS * 1000}`;
  (await cookies()).set(PASSWORD_LINK_COOKIE, `${body}.${signature(body).toString('hex')}`, {
    path: '/',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: LIFE_SECONDS,
  });
}

export async function mayChoosePassword(userId: string, now: number = Date.now()): Promise<boolean> {
  const [id, expires, sent] = ((await cookies()).get(PASSWORD_LINK_COOKIE)?.value ?? '').split('.');
  if (id !== userId || !sent || !(Number(expires) > now)) return false;
  const expected = signature(`${id}.${expires}`);
  const given = Buffer.from(sent, 'hex');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

export async function endPasswordSetting(): Promise<void> {
  (await cookies()).delete(PASSWORD_LINK_COOKIE);
}
