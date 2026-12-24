import { beforeEach, describe, expect, it, vi } from 'vitest';

const billing = vi.hoisted(() => ({ enforced: true, state: 'lapsed' as string, fails: false }));
vi.mock('@/lib/billing/enforcement', () => ({
  isBillingEnforcementEnabled: async () => billing.enforced,
}));
vi.mock('@/lib/billing/entitlement-server', () => ({
  getBrandEntitlement: async () => {
    if (billing.fails) throw new Error('subscriptions lookup failed');
    return billing.state;
  },
}));

import { listGoogleBrands } from '@/lib/google-posts/brands';
import { createVersionsForNewContent } from '@/lib/google-posts/create';
import { sendDueVersions } from '@/lib/google-posts/send';

import { addPost, createWorld, json, PARENT, type World } from './world';

let world: World;

async function sendDue() {
  const [brand] = await listGoogleBrands(world.deps.db);
  addPost(world, { scheduledFor: '2026-11-16T12:00:00.000Z' });
  await createVersionsForNewContent(world.deps, brand);
  world.clock.set('2026-11-16T12:01:00.000Z');
  return sendDueVersions(world.deps, brand, { deadline: world.clock.now().getTime() + 50_000 });
}

const creates = () => world.google.filter((request) => request.method === 'POST');

beforeEach(() => {
  Object.assign(billing, { enforced: true, state: 'lapsed', fails: false });
  world = createWorld();
  world.setGoogle(() => json({ name: `${PARENT}/localPosts/abc`, state: 'PROCESSING' }));
  for (const level of ['warn', 'log', 'error', 'info'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});

describe('Google sending and the billing hold', () => {
  it('sends nothing for a brand that may not publish, and leaves the post waiting', async () => {
    const summary = await sendDue();

    expect(creates()).toEqual([]);
    expect(summary.sent).toBe(0);
    expect(world.db.tables.gbp_posts[0]).toMatchObject({ state: 'pending' });
  });

  it('sends, and counts an error, when billing cannot be checked', async () => {
    billing.fails = true;

    const summary = await sendDue();

    expect(summary.sent).toBe(1);
    expect(summary.errors).toBe(1);
  });

  it.each([
    ['paid up', { state: 'active' }],
    ['comped', { state: 'comped' }],
    ['with enforcement off', { enforced: false }],
  ])('sends for a brand that is %s', async (_name, change) => {
    Object.assign(billing, change);

    const summary = await sendDue();

    expect(summary.sent).toBe(1);
  });
});
