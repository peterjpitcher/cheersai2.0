import { describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from '../helpers/filtering-db';

/** The wizard's draft actions touch unfinished drafts only, never a post. */

const context = vi.hoisted(() => ({ value: undefined as unknown }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => context.value }));
vi.mock('@/lib/billing/entitlement-server', () => ({ requireEntitledContext: async () => context.value }));

import { getDraft, saveDraft } from '@/app/actions/content';

const row = (id: string, overrides: Row = {}): Row => ({
  id,
  account_id: 'acc-1',
  status: 'draft',
  platform: null,
  deleted_at: null,
  body_draft: { step: 1 },
  ...overrides,
});

function seed() {
  const db = filteringDb({
    content_items: [
      row('wizard'),
      row('post', { platform: 'facebook', status: 'scheduled' }),
      row('binned', { deleted_at: '2026-10-01T00:00:00.000Z' }),
    ],
  });
  context.value = { supabase: db.client, accountId: 'acc-1' };
  return db;
}

describe('saveDraft and getDraft', () => {
  it('save and load an unfinished draft', async () => {
    const db = seed();

    const saved = await saveDraft('wizard', { step: 2 });
    expect(saved).toEqual({ success: true, revision: expect.any(String) });
    const stored = { step: 2, revision: saved.revision };
    expect(db.tables.content_items![0]!.body_draft).toEqual(stored);
    expect((await getDraft('wizard')).data?.bodyDraft).toEqual(stored);
  });

  it('refuses to save over a change made somewhere else', async () => {
    const db = seed();
    const first = await saveDraft('wizard', { step: 2 });
    await saveDraft('wizard', { step: 3 }, first.revision);

    const stale = await saveDraft('wizard', { step: 0 }, first.revision);

    expect(stale).toMatchObject({ conflict: true, error: expect.stringContaining('changed somewhere else') });
    expect((db.tables.content_items![0]!.body_draft as { step: number }).step).toBe(3);
  });

  it.each(['post', 'binned', 'missing'])('refuse %s and say the draft is gone', async (id) => {
    const db = seed();

    expect((await saveDraft(id, { step: 3 })).error).toContain('no longer here');
    expect((await getDraft(id)).error).toContain('no longer here');
    expect(db.tables.content_items!.every((item) => (item.body_draft as { step: number }).step === 1)).toBe(true);
  });
});
