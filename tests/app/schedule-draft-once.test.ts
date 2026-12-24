import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb } from '../helpers/filtering-db';

/** A wizard draft is claimed before its posts are made, so it is scheduled once. */

const context = vi.hoisted(() => ({ value: undefined as unknown }));
const scheduleContentBatch = vi.hoisted(() => vi.fn());

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/billing/entitlement-server', () => ({ requireEntitledContext: async () => context.value }));
vi.mock('@/lib/content/schedule-batch', () => ({ scheduleContentBatch, validateScheduleBatch: () => null }));
vi.mock('@/lib/audit/publish-audit', () => ({ logPublishAuditEvent: vi.fn() }));

import { createScheduledBatch } from '@/app/actions/content';

const input = {
  draftContentId: 'd1',
  contentType: 'instant_post',
  brief: {},
  selectedMediaIds: [],
  slotCopies: [],
  platforms: ['facebook'],
  mode: 'schedule',
} as never;

let db: ReturnType<typeof filteringDb>;
const draft = () => db.tables.content_items![0];

beforeEach(() => {
  vi.clearAllMocks();
  db = filteringDb({
    content_items: [{ id: 'd1', account_id: 'acc-1', status: 'draft', platform: null, deleted_at: null }],
  });
  context.value = { supabase: db.client, accountId: 'acc-1' };
  scheduleContentBatch.mockResolvedValue({ success: true, contentItemIds: ['p1'] });
});

describe('createScheduledBatch', () => {
  it('makes one batch when pressed twice at once', async () => {
    const [first, second] = await Promise.all([createScheduledBatch(input), createScheduledBatch(input)]);

    expect([first.success, second.success].filter(Boolean)).toHaveLength(1);
    expect(second.error ?? first.error).toContain('already being scheduled');
    expect(scheduleContentBatch).toHaveBeenCalledTimes(1);
    expect(db.tables.content_items).toEqual([]);
  });

  it('says a draft deleted by hand is in Trash, not being scheduled', async () => {
    draft()!.deleted_at = '2026-10-01T09:00:00.000Z';

    expect((await createScheduledBatch(input)).error).toContain('was deleted and is in Trash');
    expect(scheduleContentBatch).not.toHaveBeenCalled();
  });

  it('knows a long-running claim from a delete', async () => {
    const claimedAt = '2026-10-01T09:00:00.000Z';
    Object.assign(draft()!, { deleted_at: claimedAt, body_draft: { claimedAt } });

    expect((await createScheduledBatch(input)).error).toContain('already being scheduled');
  });

  it('keeps the draft out of Drafts while the posts are being made', async () => {
    scheduleContentBatch.mockImplementation(async () => {
      expect(draft()!.deleted_at).toEqual(expect.any(String));
      return { success: true, contentItemIds: ['p1'] };
    });

    expect((await createScheduledBatch(input)).success).toBe(true);
  });

  it('returns the draft when nothing was scheduled', async () => {
    scheduleContentBatch.mockResolvedValue({ error: 'Connect Facebook first.' });

    expect(await createScheduledBatch(input)).toEqual({ error: 'Connect Facebook first.' });
    expect(draft()!.deleted_at).toBeNull();
  });

  it.each([
    ['some posts were kept', () => scheduleContentBatch.mockResolvedValue({ error: 'Kept: Facebook.', partial: true })],
    ['the run stops part way', () => scheduleContentBatch.mockRejectedValue(new Error('connection reset'))],
  ])('does not offer the draft again when %s', async (_name, arrange) => {
    arrange();

    expect(await createScheduledBatch(input)).toMatchObject({ partial: true });
    expect(draft()!.deleted_at).toEqual(expect.any(String));
  });

  it('schedules nothing when the draft cannot be claimed', async () => {
    db.fail({ table: 'content_items', operation: 'update' });

    expect((await createScheduledBatch(input)).error).toBeTruthy();
    expect(scheduleContentBatch).not.toHaveBeenCalled();
  });
});
