'use client';

import { useEffect } from 'react';

/** The sign-in address that comes back to `path` afterwards. */
export function signInPathFor(path: string): string {
  return `/login?next=${encodeURIComponent(path)}`;
}

/**
 * Sends a signed-out visitor to sign in, remembering where they were going.
 * The server cannot see the address a layout was asked for, so the browser
 * does this; /login only ever follows a path on this site.
 */
export function SignInRedirect() {
  useEffect(() => {
    const { pathname, search, hash } = window.location;
    window.location.replace(signInPathFor(`${pathname}${search}${hash}`));
  }, []);

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <p className="text-sm">
        Taking you to sign in.{' '}
        <a href="/login" className="inline-flex min-h-11 items-center underline">
          Sign in
        </a>
      </p>
    </main>
  );
}
