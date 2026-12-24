// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const setSuperAdmin = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/(app)/admin/actions', () => ({
  archiveBrand: vi.fn(),
  assignMembership: vi.fn(),
  createBrand: vi.fn(),
  generateBookingKey: vi.fn(),
  disableBookingKey: vi.fn(),
  inviteUser: vi.fn(),
  offboardBrandAction: vi.fn(),
  purgeBrandAction: vi.fn(),
  resyncBrandFromStripe: vi.fn(),
  revokeMembership: vi.fn(),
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
    render(<AdminClient brands={[]} users={[{ userId: 'u1', email: 'a@b.test', isSuperAdmin: true, brandIds: [] }]} ingestEndpoint="https://example.test/ingest" />);

    fireEvent.click(screen.getByRole('button', { name: 'Remove admin' }));

    expect(await screen.findByText('The last administrator cannot be removed.')).toBeTruthy();
  });
});
