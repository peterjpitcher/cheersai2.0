import { beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const ADMIN_ID = '9b2f6a51-3c4d-4e8f-9a1b-2c3d4e5f6a7b';
const NEW_USER_ID = '2a4c6e80-1b3d-4f5a-8b7c-9d0e1f2a3b4c';
const BRAND_ID = '3c5e7a91-2d4f-4a6b-9c8d-0e1f2a3b4c5d';

const mockGenerateLink = vi.fn();
const mockGetUserById = vi.fn();
const mockUpsert = vi.fn();
const mockOwners = vi.fn();
const mockAccountsIn = vi.fn();

const supabase = {
  auth: { admin: { generateLink: mockGenerateLink, getUserById: mockGetUserById } },
  from: vi.fn((table: string) => {
    if (table === 'account_members') {
      const owners = { eq: () => owners, limit: () => mockOwners() };
      return { upsert: (...args: unknown[]) => ({ select: () => mockUpsert(...args) }), select: () => owners };
    }
    if (table === 'accounts') return { select: () => ({ in: mockAccountsIn }) };
    throw new Error(`unexpected table ${table}`);
  }),
};

vi.mock('@/lib/auth/server', () => ({
  requireAuthContext: vi.fn(async () => ({ isSuperAdmin: true, user: { id: ADMIN_ID }, supabase })),
}));

const mockSendEmail = vi.fn();
vi.mock('@/lib/email/resend', () => ({ sendEmail: (...args: unknown[]) => mockSendEmail(...args) }));

const mockLogAdminEvent = vi.fn();
vi.mock('@/lib/admin/audit', () => ({ recordAdminEvent: async (...a: unknown[]) => {
    // The real one never throws (src/lib/admin/audit.ts).
    try {
      await mockLogAdminEvent(...a);
    } catch {}
  } }));

vi.mock('@/lib/logging', () => ({ createLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }) }));
vi.mock('@/env', () => ({ env: { client: { NEXT_PUBLIC_SITE_URL: 'https://cheers.orangejelly.co.uk' }, server: {} } }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const { inviteUser, sendPasswordLink } = await import('@/app/(app)/admin/actions');

const INVITE = { email: 'owner@newvenue.test', accountIds: [BRAND_ID] };

beforeEach(() => {
  vi.clearAllMocks();
  mockGenerateLink.mockResolvedValue({
    data: { user: { id: NEW_USER_ID }, properties: { hashed_token: 'invite-token' } },
    error: null,
  });
  mockUpsert.mockResolvedValue({ data: [{ account_id: BRAND_ID }], error: null });
  mockOwners.mockResolvedValue({ data: [{ user_id: 'o1' }], error: null });
  mockAccountsIn.mockResolvedValue({ data: [{ business_name: 'The New Venue' }], error: null });
  mockSendEmail.mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------

describe('inviteUser', () => {
  it('creates the login without Supabase sending mail, saves access, then emails our link', async () => {
    const result = await inviteUser(INVITE);

    expect(result).toEqual({ success: true });
    expect(mockGenerateLink).toHaveBeenCalledWith({ type: 'invite', email: INVITE.email });
    expect(mockUpsert).toHaveBeenCalledWith(
      [{ account_id: BRAND_ID, user_id: NEW_USER_ID, role: 'member', created_by: ADMIN_ID }],
      { onConflict: 'account_id,user_id', ignoreDuplicates: true },
    );

    const sent = mockSendEmail.mock.calls[0]?.[0] as { to: string; html: string; required: boolean };
    expect(sent.to).toBe(INVITE.email);
    expect(sent.required).toBe(true);
    expect(sent.html).toContain('https://cheers.orangejelly.co.uk/auth/confirm?token_hash=invite-token&amp;type=invite');
    expect(sent.html).toContain('The New Venue');
    // Brand access is written before the email goes out.
    expect(mockUpsert.mock.invocationCallOrder[0]).toBeLessThan(mockSendEmail.mock.invocationCallOrder[0]);
  });

  it('adds them as an owner only when owner is chosen, and keeps the address out of the audit', async () => {
    await inviteUser({ ...INVITE, role: 'owner' });

    expect(mockUpsert.mock.calls[0]?.[0]).toEqual([expect.objectContaining({ role: 'owner' })]);
    expect(JSON.stringify(mockLogAdminEvent.mock.calls)).not.toContain(INVITE.email);
  });

  it('says when someone keeps the role they had, and records no role for them', async () => {
    mockUpsert.mockResolvedValue({ data: [], error: null });
    mockAccountsIn.mockResolvedValue({ data: [{ id: BRAND_ID, business_name: 'The New Venue' }], error: null });

    const result = await inviteUser(INVITE);

    expect(result).toEqual({ success: true, notice: 'They already had access to The New Venue, so they keep the role they had there.' });
    expect(mockLogAdminEvent.mock.calls.at(-1)?.[0]).toMatchObject({ detail: { unchanged: [BRAND_ID] } });
    expect(mockLogAdminEvent.mock.calls.at(-1)?.[0]).not.toHaveProperty('detail.role');
  });

  it('warns when the brand they join as a member has no owner', async () => {
    mockOwners.mockResolvedValue({ data: [], error: null });

    const result = await inviteUser(INVITE);

    expect(result).toEqual({ success: true, notice: expect.stringContaining('has no owner') });
  });

  it('sends nothing and tells the admin when brand access cannot be saved', async () => {
    mockUpsert.mockResolvedValue({ error: { message: 'db down' } });

    const result = await inviteUser(INVITE);

    expect(result.success).toBeUndefined();
    expect(result.error).toMatch(/no email was sent/);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it('tells the admin and records a failure when the email cannot be sent', async () => {
    mockSendEmail.mockRejectedValue(new Error('Resend down'));

    const result = await inviteUser(INVITE);

    expect(result.success).toBeUndefined();
    expect(result.error).toMatch(/Send password link/);
    expect(mockUpsert).toHaveBeenCalled();
    expect(mockLogAdminEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'invite_user', result: 'failure' }));
  });

  it('points the admin at brand assignment when the login already exists', async () => {
    mockGenerateLink.mockResolvedValue({ data: { user: null, properties: null }, error: { message: 'already registered' } });

    const result = await inviteUser(INVITE);

    expect(result.error).toMatch(/assign them a brand/);
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });
});

describe('sendPasswordLink', () => {
  beforeEach(() => {
    mockGetUserById.mockResolvedValue({ data: { user: { email: 'owner@newvenue.test' } }, error: null });
    mockGenerateLink.mockResolvedValue({ data: { properties: { hashed_token: 'reset-token' } }, error: null });
  });

  it('emails a recovery link to the user', async () => {
    expect(await sendPasswordLink(NEW_USER_ID)).toEqual({ success: true });
    expect(mockGenerateLink).toHaveBeenCalledWith({ type: 'recovery', email: 'owner@newvenue.test' });
    const sent = mockSendEmail.mock.calls[0]?.[0] as { html: string };
    expect(sent.html).toContain('type=recovery');
  });

  it('shows an error when the email cannot be sent', async () => {
    mockSendEmail.mockRejectedValue(new Error('Resend down'));
    const result = await sendPasswordLink(NEW_USER_ID);
    expect(result.error).toMatch(/failed to send/);
  });

  it('rejects a malformed user id', async () => {
    expect(await sendPasswordLink('not-a-uuid')).toEqual({ error: 'Invalid user.' });
    expect(mockGetUserById).not.toHaveBeenCalled();
  });
});
