import { describe, expect, it } from 'vitest';

import { revokeMetaUserData } from '@/lib/meta/data-requests';
import { filteringDb } from '../../helpers/filtering-db';

describe('revoking a Meta connection', () => {
  it('clears both expiry columns with the tokens', async () => {
    const db = filteringDb({
      social_connections: [{ id: 'c1', meta_user_id: 'u1', status: 'active', expires_at: '2027-01-01T00:00:00.000Z', token_expires_at: null }],
      token_vault: [{ social_connection_id: 'c1' }],
      meta_ad_accounts: [],
    });

    await revokeMetaUserData(db.client as never, 'u1', { kind: 'data_deletion' as never, issuedAt: null });

    expect(db.tables.social_connections![0]).toMatchObject({ status: 'needs_action', expires_at: null, token_expires_at: null });
  });
});
