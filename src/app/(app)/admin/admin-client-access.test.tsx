// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const setSuperAdmin = vi.fn();
const revokeMembership = vi.fn(async () => ({ success: true }));
const assignMembership = vi.fn(async (): Promise<{ success: boolean; notice?: string }> => ({ success: true }));
const inviteUser = vi.fn();
const clearBookingIngestKey = vi.fn(async () => ({ success: true }));

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }), unstable_rethrow: () => {} }));
vi.mock('@/app/(app)/admin/actions', () => ({
  archiveBrand: vi.fn(),
  assignMembership: (...args: unknown[]) => (assignMembership as (...a: unknown[]) => unknown)(...args),
  createBrand: vi.fn(),
  generateBookingKey: vi.fn(),
  disableBookingKey: vi.fn(),
  clearBookingIngestKey: () => clearBookingIngestKey(),
  inviteUser: (...args: unknown[]) => inviteUser(...args),
  offboardBrandAction: vi.fn(),
  purgeBrandAction: vi.fn(),
  resyncBrandFromStripe: vi.fn(),
  revokeMembership: (...args: unknown[]) => (revokeMembership as (...a: unknown[]) => unknown)(...args),
  sendPasswordLink: vi.fn(),
  setBillingOverride: vi.fn(),
  setBrandFeature: vi.fn(),
  setSuperAdmin: (...args: unknown[]) => setSuperAdmin(...args),
}));
vi.mock('@/features/admin/signups-card-loader', () => ({ SignupsCardLoader: () => null }));

const { AdminClient } = await import('./admin-client');

afterEach(() => cleanup());

describe('admin user row', () => {
  it('says why when a change is refused', async () => {
    setSuperAdmin.mockResolvedValue({ error: 'The last administrator cannot be removed.' });
    render(<AdminClient brands={[]} users={[{ userId: 'u1', email: 'a@b.test', isSuperAdmin: true, brandIds: [], roles: {} }]} ingestEndpoint="https://example.test/ingest" />);

    fireEvent.click(screen.getByRole('button', { name: 'Remove admin' }));
    expect(setSuperAdmin).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove admin rights' }));

    expect(await screen.findByText('The last administrator cannot be removed.')).toBeTruthy();
  });

  const person = { userId: 'u2', email: 'c@d.test', isSuperAdmin: false, brandIds: ['b1'], roles: { b1: 'owner' as const } };
  const brand = (accountId: string, name: string) => ({ accountId, name, archivedAt: null, features: {}, billing: { state: 'comped', heldPosts: 0, override: null, subscription: null } }) as never;

  it('shows the role and asks before removing access', async () => {
    render(<AdminClient brands={[brand('b1', 'The Crown')]} users={[person]} ingestEndpoint="https://example.test/ingest" />);

    fireEvent.click(screen.getByRole('button', { name: /The Crown \(owner\)/ }));
    expect(revokeMembership).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove access' }));

    await waitFor(() => expect(revokeMembership).toHaveBeenCalledWith('u2', 'b1'));
  });

  it('adds someone as a member unless owner is chosen, after asking', async () => {
    render(<AdminClient brands={[brand('b1', 'The Crown'), brand('b2', 'The Bell')]} users={[person]} ingestEndpoint="https://example.test/ingest" />);

    fireEvent.change(screen.getByLabelText('Grant brand access'), { target: { value: 'b2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(assignMembership).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Add as member' }));

    await waitFor(() => expect(assignMembership).toHaveBeenCalledWith('u2', 'b2', 'member'));
  });
});

describe('booking keys', () => {
  const brand = { accountId: 'b1', name: 'The Crown', archivedAt: null, features: {}, bookingIngestConfigured: true, billing: { state: 'comped', heldPosts: 0, override: null, subscription: null } } as never;

  it('are disabled only after agreeing, and never on Cancel', async () => {
    render(<AdminClient brands={[brand]} users={[]} ingestEndpoint="https://example.test/ingest" />);

    fireEvent.click(screen.getByRole('button', { name: 'Disable' }));
    const dialog = await screen.findByRole('dialog', { name: 'Disable booking ingestion for this brand?' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(clearBookingIngestKey).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Disable' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disable' }));
    await waitFor(() => expect(clearBookingIngestKey).toHaveBeenCalledTimes(1));
  });
});

describe('what an add or invite has to say', () => {
  const brands = [{ accountId: 'b1', name: 'The Crown', archivedAt: null, features: {}, billing: { state: 'comped', heldPosts: 0, override: null, subscription: null } }] as never;
  const nobody = { userId: 'u3', email: 'e@f.test', isSuperAdmin: false, brandIds: [], roles: {} };

  it('is shown after adding someone', async () => {
    assignMembership.mockResolvedValueOnce({ success: true, notice: 'This brand has no owner.' });
    render(<AdminClient brands={brands} users={[nobody]} ingestEndpoint="https://example.test/ingest" />);

    fireEvent.change(screen.getByLabelText('Grant brand access'), { target: { value: 'b1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add as member' }));

    expect(await screen.findByText('This brand has no owner.')).toBeTruthy();
  });

  it('is shown after an invite', async () => {
    inviteUser.mockResolvedValueOnce({ success: true, notice: 'They keep the role they had.' });
    render(<AdminClient brands={brands} users={[]} ingestEndpoint="https://example.test/ingest" />);

    fireEvent.click(screen.getByRole('button', { name: 'Send invite' }));

    expect(await screen.findByText('Invite sent. They keep the role they had.')).toBeTruthy();
  });
});

describe('a change that fails', () => {
  it('asks for the screen again when the call throws', async () => {
    refresh.mockClear();
    inviteUser.mockRejectedValueOnce(new Error('lost'));
    render(<AdminClient brands={[]} users={[]} ingestEndpoint="https://example.test/ingest" />);

    fireEvent.click(screen.getByRole('button', { name: 'Send invite' }));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });
});
