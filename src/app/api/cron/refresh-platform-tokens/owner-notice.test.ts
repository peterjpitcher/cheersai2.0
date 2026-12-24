/** A connection the renewal marks is raised for the owner; a half set up one is not. */

import { describe, expect, it, vi } from 'vitest';

import { filteringDb } from '../../../../../tests/helpers/filtering-db';

const service = vi.hoisted(() => ({ client: undefined as unknown }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('@/env', () => ({ env: { client: {}, server: {} } }));
vi.mock('@/lib/email/resend', () => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => service.client }));
vi.mock('@/lib/connections/pinterest-config', () => ({ pinterestClient: () => ({}) }));
vi.mock('@/lib/connections/pinterest-token', () => ({ refreshPinterestTokensDue: refresh }));
vi.mock('@/lib/security/cron-auth', () => ({ verifyCronAuth: () => ({ authorised: true }) }));

import { GET } from './route';

describe('refresh-platform-tokens', () => {
  it('raises a notice for a connection that stopped working in this run', async () => {
    const db = filteringDb({
      social_connections: [
        { id: 'conn-1', account_id: 'acc-1', provider: 'pinterest', status: 'active' },
        { id: 'conn-2', account_id: 'acc-2', provider: 'pinterest', status: 'needs_action' },
      ],
      notifications: [],
    });
    service.client = db.client;
    refresh.mockImplementation(async () => {
      db.tables.social_connections![0]!.status = 'needs_action';
      return { checked: 1, due: 1, refreshed: 0, reconnectNeeded: 1, failed: 0 };
    });

    const response = await GET(new Request('http://localhost/api/cron/refresh-platform-tokens'));

    expect(response.status).toBe(200);
    expect(db.tables.notifications).toEqual([
      expect.objectContaining({ category: 'connection_needs_action', account_id: 'acc-1', resource_id: 'conn-1' }),
    ]);
  });
});
