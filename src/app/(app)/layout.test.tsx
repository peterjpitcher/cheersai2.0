import type { ReactElement } from 'react';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The notices around the (app) screens are each looked up on their own, after
// the signed-in check, and say so when the lookup fails. Two of them re-check
// sign-in through requireAuthContext(), which redirects by throwing, and that
// redirect must not be mistaken for a failed lookup.

const USER = { id: 'u1', email: 'owner@example.com', activeAccountId: 'a1', accountId: 'a1', brands: [], features: {} };
const mockUser = vi.fn(async (): Promise<Record<string, unknown> | null> => USER);
const mockHealth = vi.fn(async (): Promise<unknown[]> => []);
const mockCount = vi.fn(async (): Promise<number> => 0);

vi.mock('@/lib/auth/server', () => ({ getCurrentUser: () => mockUser() }));
vi.mock('@/lib/connections/health', () => ({ getConnectionHealthSummaries: () => mockHealth() }));
vi.mock('@/lib/planner/notifications', () => ({ getUnreadNotificationCount: () => mockCount() }));
const mockInvitations = vi.fn(async (): Promise<unknown[]> => []);
vi.mock('@/lib/team/invitations', () => ({ INVITATIONS_PATH: '/invitations', listPendingInvitationsForUser: () => mockInvitations() }));
const mockEnforced = vi.fn(async (): Promise<boolean> => false);
vi.mock('@/lib/billing/enforcement', () => ({ isBillingEnforcementEnabled: () => mockEnforced() }));
vi.mock('@/lib/billing/entitlement-server', () => ({ ENTITLEMENT_MESSAGES: {}, getBrandEntitlement: vi.fn() }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => ({}) }));
vi.mock('@/lib/auth/actions', () => ({ signOut: vi.fn() }));
vi.mock('@/components/layout/app-shell', () => ({ AppShell: () => null }));
vi.mock('@/components/providers/app-providers', () => ({ AppProviders: () => null }));
vi.mock('@/features/connections/connection-toast', () => ({ ConnectionHealthToast: () => null }));

const { default: AppLayout } = await import('@/app/(app)/layout');

type AnyElement = ReactElement<Record<string, unknown>>;

/** Depth-first search of a server-component element tree, slots included, for a named component. */
function findComponent(node: unknown, name: string): AnyElement | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findComponent(child, name);
      if (found) return found;
    }
    return null;
  }
  const element = node as AnyElement;
  if (typeof element.type === 'function' && element.type.name === name) return element;
  return findComponent(element.props?.children, name) ?? findComponent(element.props?.notificationBell, name);
}

/** Runs one streamed piece of the layout, as the server does, and returns what it draws. */
async function stream(name: string): Promise<unknown> {
  const element = findComponent(await AppLayout({ children: null }), name)!;
  return (element.type as (props: unknown) => Promise<unknown>)(element.props);
}

/** The text of an element tree. */
function words(node: unknown): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(words).join('');
  if (!node || typeof node !== 'object') return '';
  return words((node as AnyElement).props?.children);
}

/** What requireAuthContext() throws when the session has ended: Next's real redirect signal. */
function signInRedirect(): unknown {
  try {
    redirect('/auth/login');
  } catch (error) {
    return error;
  }
  throw new Error('redirect() did not throw');
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUser.mockResolvedValue(USER);
  mockHealth.mockResolvedValue([]);
  mockCount.mockResolvedValue(0);
  mockInvitations.mockResolvedValue([]);
  mockEnforced.mockResolvedValue(false);
});

describe('(app) layout notices', () => {
  it('draws the screen without waiting for any of them', async () => {
    const never = new Promise<never>(() => {});
    mockHealth.mockReturnValue(never);
    mockCount.mockReturnValue(never);
    mockInvitations.mockReturnValue(never);
    mockEnforced.mockReturnValue(never);

    await expect(AppLayout({ children: null })).resolves.toBeTruthy();
  });

  it.each([
    ['ConnectionNotice', () => mockHealth],
    ['UnreadBell', () => mockCount],
  ])('lets a sign-in redirect from %s through', async (name, lookup) => {
    const signal = signInRedirect();
    (lookup() as ReturnType<typeof vi.fn>).mockRejectedValue(signal);

    await expect(stream(name)).rejects.toBe(signal);
  });

  it.each([
    ['ConnectionNotice', () => mockHealth, 'We could not check your connections.'],
    ['BillingBanner', () => mockEnforced, 'We could not check your billing just now.'],
    ['InvitationsBanner', () => mockInvitations, 'We could not check for invitations.'],
  ])('says so when %s cannot be read', async (name, lookup, message) => {
    (lookup() as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('db down'));

    expect(words(await stream(name))).toContain(message);
  });

  it('marks the bell as not counted rather than showing none unread', async () => {
    mockCount.mockRejectedValue(new Error('notifications lookup failed'));

    expect(((await stream('UnreadBell')) as AnyElement).props.count).toBeNull();
  });
});

describe('(app) layout signed out', () => {
  it('renders none of the app, only the way to sign in and come back', async () => {
    mockUser.mockResolvedValue(null);

    const tree = await AppLayout({ children: 'private page' });

    expect((tree as AnyElement).type).toHaveProperty('name', 'SignInRedirect');
  });
});
