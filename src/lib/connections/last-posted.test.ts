import { describe, expect, it, vi } from 'vitest';

import { readLastPosted } from '@/lib/connections/last-posted';
import { filteringDb } from '../../../tests/helpers/filtering-db';

let db: ReturnType<typeof filteringDb>;
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => db.client }));

const job = (account_id: string, platform: string, sent_at: string, state = 'sent') => ({ account_id, platform, state, sent_at });

describe('readLastPosted', () => {
  it("takes the brand's latest sent post for that platform only", async () => {
    db = filteringDb({
      platform_send_jobs: [
        job('a1', 'linkedin', '2026-12-01T09:00:00.000Z'),
        job('a1', 'linkedin', '2026-12-03T09:00:00.000Z'),
        job('a1', 'linkedin', '2026-12-20T09:00:00.000Z', 'failed'),
        job('a1', 'pinterest', '2026-12-21T09:00:00.000Z'),
        job('a2', 'linkedin', '2026-12-22T09:00:00.000Z'),
      ],
    });

    await expect(readLastPosted('a1', 'linkedin')).resolves.toEqual({ lastPublishedAt: '2026-12-03T09:00:00.000Z' });
  });

  it('says it could not be read, rather than never posted', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    db = filteringDb({ gbp_posts: [] });
    db.fail({ table: 'gbp_posts', operation: 'select' });

    await expect(readLastPosted('a1', 'gbp')).resolves.toEqual({ lastPublishedUnknown: true });
  });
});
