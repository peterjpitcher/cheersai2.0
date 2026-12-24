/**
 * The last app page asked for while moving round the app, kept in the browser.
 * A session that ends there lands on /login with no `next`, and the sign-in
 * form uses this instead. Pressing a button (an action, such as sign out)
 * forgets it.
 */
let asked: string | null = null;

export function rememberAskedPath(url: URL): void {
  if (url.pathname === '/login' || url.pathname.startsWith('/auth/')) return;
  const query = new URLSearchParams(url.search);
  query.delete('_rsc');
  const search = query.toString();
  asked = `${url.pathname}${search ? `?${search}` : ''}`;
}

export function forgetAskedPath(): void {
  asked = null;
}

export function askedPath(): string | null {
  return asked;
}
