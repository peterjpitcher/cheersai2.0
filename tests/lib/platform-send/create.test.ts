import { describe, expect, it } from 'vitest';

import { listPlatformSendBrands } from '@/lib/platform-send/brands';
import { createPlatformSendJobs } from '@/lib/platform-send/create';

import { ACCOUNT, OTHER_ACCOUNT, PIN_CONNECTION, createWorld, type createWorld as World } from './world';

async function createAll(world: ReturnType<typeof World>): Promise<number> {
  let created = 0;
  for (const brand of await listPlatformSendBrands(world.deps.db)) {
    created += (await createPlatformSendJobs(world.deps, brand)).created;
  }
  return created;
}

describe('the create phase', () => {
  it('makes one pending job per scheduled post, copying its time', async () => {
    const world = createWorld();
    const post = world.addPost({ scheduledFor: '2026-12-30T09:00:00.000Z' });

    expect(await createAll(world)).toBe(1);
    expect(world.job(post)).toMatchObject({
      account_id: ACCOUNT,
      platform: 'linkedin',
      state: 'pending',
      scheduled_for: '2026-12-30T09:00:00.000Z',
    });
    expect(await createAll(world)).toBe(0);
    expect(world.db.rows('platform_send_jobs')).toHaveLength(1);
  });

  it('ignores drafts, binned posts, posts with no time and Meta posts', async () => {
    const world = createWorld();
    world.addPost({ status: 'draft' });
    world.addPost({ deletedAt: '2026-12-22T09:00:00.000Z' });
    world.addPost({ scheduledFor: null });
    world.addPost({ platform: 'facebook' });

    expect(await createAll(world)).toBe(0);
  });

  it('needs both the switch and an active connection', async () => {
    const world = createWorld();
    world.addPost({ platform: 'pinterest' });
    // Connected but not switched on.
    world.db.seed('social_connections', [{ id: PIN_CONNECTION, account_id: ACCOUNT, provider: 'pinterest', status: 'active' }]);
    expect(await createAll(world)).toBe(0);

    // Switched on but the connection needs a person.
    world.db.tables.accounts[0].pinterest_enabled = true;
    world.db.tables.social_connections[1].status = 'needs_action';
    expect(await createAll(world)).toBe(0);

    world.db.tables.social_connections[1].status = 'active';
    expect(await createAll(world)).toBe(1);
  });

  it("never touches another brand's posts, and scopes every read by brand", async () => {
    const world = createWorld();
    world.addPost({ account: OTHER_ACCOUNT });

    expect(await createAll(world)).toBe(0);
    for (const query of world.db.queries.filter((q) => q.table === 'content_items')) {
      expect(query.eq).toContainEqual(['account_id', ACCOUNT]);
    }
  });

  it('finds no brand when nothing is switched on and there are no jobs', async () => {
    const world = createWorld();
    world.db.tables.accounts[0].linkedin_enabled = false;
    expect(await listPlatformSendBrands(world.deps.db)).toEqual([]);
  });
});
