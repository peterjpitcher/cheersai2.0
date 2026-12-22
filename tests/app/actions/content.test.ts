import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Module mocks — must be declared before any import that triggers the modules
// ---------------------------------------------------------------------------

vi.mock('@/lib/auth/server', () => ({
  requireAuthContext: vi.fn(),
}));

vi.mock('@/lib/publishing/queue', () => ({
  enqueueAndDispatch: vi.fn().mockResolvedValue({ jobId: 'job-1', dispatched: false }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Imports (after mocks)
// ---------------------------------------------------------------------------

import { requireAuthContext } from '@/lib/auth/server';
import { enqueueAndDispatch } from '@/lib/publishing/queue';

// ---------------------------------------------------------------------------
// Chainable Supabase mock builder
//
// Each call to createChainMock() returns an object where every builder method
// returns `this`, and terminal methods (single, maybeSingle) return queued
// results. All method calls are tracked for assertion.
// ---------------------------------------------------------------------------

function createChainMock() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const terminalResults: Array<{ data?: unknown; error?: { message: string } | null }> = [];
  let terminalIdx = 0;

  function nextTerminal() {
    const result = terminalResults[terminalIdx] ?? { data: null, error: null };
    terminalIdx++;
    return result;
  }

  const chain: Record<string, unknown> = {};

  const builderMethods = ['from', 'select', 'insert', 'upsert', 'update', 'delete', 'eq', 'is', 'or', 'not', 'order', 'in', 'limit', 'gte', 'lte'];
  for (const method of builderMethods) {
    chain[method] = vi.fn((...args: unknown[]) => {
      calls.push({ method, args });
      return chain;
    });
  }

  // Terminal methods resolve from the queue
  chain.single = vi.fn(() => {
    calls.push({ method: 'single', args: [] });
    return Promise.resolve(nextTerminal());
  });
  chain.maybeSingle = vi.fn(() => {
    calls.push({ method: 'maybeSingle', args: [] });
    return Promise.resolve(nextTerminal());
  });
  // Multi-row lookups (media ownership, story media readiness) close with
  // .returns<T>(), so treat that as a terminal drawing from the same queue.
  chain.returns = vi.fn(() => {
    calls.push({ method: 'returns', args: [] });
    return Promise.resolve(nextTerminal());
  });

  // Also make the chain itself thenable for queries that end without single/maybeSingle
  // (e.g., .insert().select() that returns { data: [...], error: null })
  chain.then = undefined; // not thenable by default

  return {
    mock: chain,
    calls,
    enqueueResult(result: { data?: unknown; error?: { message: string } | null }) {
      terminalResults.push(result);
    },
    /** Make the next builder method that would normally chain instead resolve as terminal */
    reset() {
      calls.length = 0;
      terminalResults.length = 0;
      terminalIdx = 0;
    },
    /** Check if a specific .eq(col, val) was called */
    hasEqCall(col: string, val: string): boolean {
      return calls.some((c) => c.method === 'eq' && c.args[0] === col && c.args[1] === val);
    },
  };
}

// ---------------------------------------------------------------------------
// createScheduledBatch
// ---------------------------------------------------------------------------

describe('createScheduledBatch', () => {
  let supabaseMock: ReturnType<typeof createChainMock>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();

    supabaseMock = createChainMock();

    vi.mocked(requireAuthContext).mockResolvedValue({
      supabase: supabaseMock.mock as never,
      accountId: 'acc-1',
      activeAccountId: 'acc-1',
      brands: [{ accountId: 'acc-1', name: 'Test', timezone: 'Europe/London', features: { paidAds: false, tournaments: false, managementImport: false, googlePosts: false, linkedin: false, pinterest: false }, role: 'owner', joinedAt: null }],
      isSuperAdmin: false,
    features: { paidAds: false, tournaments: false, managementImport: false, googlePosts: false, linkedin: false, pinterest: false },
    role: 'owner',
      user: { id: 'user-1', email: 'test@test.com', accountId: 'acc-1', activeAccountId: 'acc-1', businessName: 'Test', timezone: 'Europe/London', brands: [{ accountId: 'acc-1', name: 'Test', timezone: 'Europe/London', features: { paidAds: false, tournaments: false, managementImport: false, googlePosts: false, linkedin: false, pinterest: false }, role: 'owner', joinedAt: null }], isSuperAdmin: false } as never,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * The offer fixtures below run in May 2026, and the server refuses an offer
   * whose end date has passed, so those tests pin the clock to the offer's
   * first day (Friday 1 May 2026, 09:00 BST). Only Date is faked.
   */
  function pinClockBeforeOfferEnds(): void {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-01T08:00:00.000Z'));
  }

  it('refuses an offer whose end date has passed, before writing anything', async () => {
    // Tuesday 29 September 2026, 09:00 BST; the offer ended yesterday.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-29T08:00:00.000Z'));

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'promotion',
      brief: {
        title: 'Two for one',
        offerSummary: 'Two for one on all cocktails.',
        endDate: '2026-09-28',
        platforms: ['facebook'],
        placements: ['feed'],
      },
      selectedMediaIds: [],
      slotCopies: [
        {
          slotKey: 'slot-1',
          scheduledAt: '2026-09-29T11:00:00.000Z',
          label: 'Launch',
          copy: { facebook: { body: 'FB promo' }, instagram: { body: 'IG promo' } },
        },
      ],
      platforms: ['facebook'],
      mode: 'schedule',
    });

    expect(result).toEqual({ error: 'The offer end date has passed. Choose today or a later date.' });
    expect(supabaseMock.calls.some((call) => call.method === 'insert')).toBe(false);
    expect(enqueueAndDispatch).not.toHaveBeenCalled();
  });

  it('refuses an offer whose start date is after its end date, before writing anything', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-29T08:00:00.000Z'));

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'promotion',
      brief: {
        title: 'Two for one',
        offerSummary: 'Two for one on all cocktails.',
        startDate: '2026-10-20',
        endDate: '2026-10-09',
        platforms: ['facebook'],
        placements: ['feed'],
      },
      selectedMediaIds: [],
      slotCopies: [
        {
          slotKey: 'slot-1',
          scheduledAt: '2026-10-01T11:00:00.000Z',
          label: 'Launch',
          copy: { facebook: { body: 'FB promo' }, instagram: { body: 'IG promo' } },
        },
      ],
      platforms: ['facebook'],
      mode: 'schedule',
    });

    expect(result).toEqual({
      error: 'The offer start date is after the end date. Choose a start date on or before the end date.',
    });
    expect(supabaseMock.calls.some((call) => call.method === 'insert')).toBe(false);
    expect(enqueueAndDispatch).not.toHaveBeenCalled();
  });

  it('refuses to save a draft of an offer whose end date has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-29T08:00:00.000Z'));

    const { createDraft } = await import('@/app/actions/content');

    const result = await createDraft({
      contentType: 'promotion',
      title: 'Two for one',
      offerSummary: 'Two for one on all cocktails.',
      endDate: '2026-09-28',
      platforms: ['facebook'],
    });

    expect(result).toEqual({ error: 'The offer end date has passed. Choose today or a later date.' });
    expect(supabaseMock.calls.some((call) => call.method === 'insert')).toBe(false);
  });

  it('refuses to save a draft of an offer whose start date is after its end date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-29T08:00:00.000Z'));

    const { createDraft } = await import('@/app/actions/content');

    const result = await createDraft({
      contentType: 'promotion',
      title: 'Two for one',
      offerSummary: 'Two for one on all cocktails.',
      startDate: '2026-10-20',
      endDate: '2026-10-09',
      platforms: ['facebook'],
    });

    expect(result).toEqual({
      error: 'The offer start date is after the end date. Choose a start date on or before the end date.',
    });
    expect(supabaseMock.calls.some((call) => call.method === 'insert')).toBe(false);
  });

  it('saves a draft of an offer that ends today', async () => {
    // Tuesday 29 September 2026, 09:00 BST; the offer's last day is today.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-29T08:00:00.000Z'));
    supabaseMock.enqueueResult({ data: { id: 'draft-9' }, error: null }); // content_items insert

    const { createDraft } = await import('@/app/actions/content');

    const result = await createDraft({
      contentType: 'promotion',
      title: 'Two for one',
      offerSummary: 'Two for one on all cocktails.',
      endDate: '2026-09-29',
      platforms: ['facebook'],
    });

    expect(result).toEqual({ success: true, id: 'draft-9' });
  });

  it('creates publish_jobs for every content item in schedule mode', async () => {
    // 1. Draft lookup (.from('content_items').select('id').eq(...).eq(...).single())
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null });
    // 2. Campaign insert (.from('campaigns').insert(...).select('id').single())
    supabaseMock.enqueueResult({ data: { id: 'camp-1' }, error: null });
    // 3. Content items insert (.from('content_items').insert(...).select('id, platform'))
    //    — This ends with .select() not .single(), so we need the select to act as terminal.
    //    Override select to return the data for this specific call.
    let selectCallCount = 0;
    (supabaseMock.mock as Record<string, unknown>).select = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'select', args });
      selectCallCount++;
      // Call 1: draft .select('id') — chain continues to .eq().eq().single()
      // Call 2: campaign .select('id') — chain continues to .single()
      // Call 3: content_items .select('id, platform') — this IS the terminal
      if (selectCallCount === 3) {
        return {
          data: [
            { id: 'ci-1', platform: 'facebook' },
            { id: 'ci-2', platform: 'instagram' },
            { id: 'ci-3', platform: 'facebook' },
            { id: 'ci-4', platform: 'instagram' },
          ],
          error: null,
        };
      }
      return supabaseMock.mock; // chain continues
    });

    // 4. Variants upsert — chain ends at .upsert() which should resolve
    let upsertCallCount = 0;
    (supabaseMock.mock as Record<string, unknown>).upsert = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'upsert', args });
      upsertCallCount++;
      if (upsertCallCount === 1) {
        // Variant upsert — return success directly
        return Promise.resolve({ error: null });
      }
      return supabaseMock.mock; // chain continues
    });

    // 5. Draft delete — chain .delete().eq().eq().eq() should resolve
    (supabaseMock.mock as Record<string, unknown>).delete = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'delete', args });
      return supabaseMock.mock;
    });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'event',
      brief: { title: 'Test Event', eventName: 'Test Event', platforms: ['facebook', 'instagram'], eventDate: '2026-06-15', eventTime: '19:00', placements: ['feed'] },
      selectedMediaIds: [],
      slotCopies: [
        {
          slotKey: 'slot-1',
          scheduledAt: '2026-06-14T10:00:00.000Z',
          label: '1 day to go',
          copy: {
            facebook: {
              body: 'FB1',
              ctaText: 'Book now',
              hashtags: ['#Generated'],
              publishBodyOverride: 'FB1 edited final\n\nCustom booking line\n\n#Edited',
            },
            instagram: { body: 'IG1' },
          },
        },
        {
          slotKey: 'slot-2',
          scheduledAt: '2026-06-15T10:00:00.000Z',
          label: 'Event day',
          copy: {
            facebook: { body: 'FB2' },
            instagram: { body: 'IG2' },
          },
        },
      ],
      platforms: ['facebook', 'instagram'],
      mode: 'schedule',
    });

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    // 2 slots x 2 platforms = 4 content items = 4 enqueue calls
    expect(enqueueAndDispatch).toHaveBeenCalledTimes(4);
    expect(enqueueAndDispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: 'acc-1',
        platform: 'facebook',
      }),
    );

    const contentInsertCall = supabaseMock.calls.find((call) => {
      if (call.method !== 'insert') return false;
      const payload = call.args[0];
      return Array.isArray(payload) && Boolean((payload[0] as Record<string, unknown> | undefined)?.prompt_context);
    });
    const contentRows = contentInsertCall?.args[0] as Array<Record<string, unknown>>;
    expect(contentRows[0]?.prompt_context).toEqual(expect.objectContaining({
      timingLabel: 'tomorrow',
      temporalInstruction: expect.stringContaining('tomorrow'),
      proximityLabel: 'TOMORROW NIGHT',
      eventStart: expect.stringContaining('2026-06-15T19:00:00.000+01:00'),
    }));

    const variantUpsertCall = supabaseMock.calls.find((call) => call.method === 'upsert');
    const variantRows = variantUpsertCall?.args[0] as Array<Record<string, unknown>>;
    expect(variantRows[0]?.body).toBe('FB1 edited final\n\nCustom booking line\n\n#Edited');
    expect(variantRows[0]?.preview_data).toEqual(expect.objectContaining({
      structuredCopy: expect.objectContaining({
        publishBodyOverride: 'FB1 edited final\n\nCustom booking line\n\n#Edited',
      }),
    }));
    // Events auto-enable a dynamic date overlay: with no overlay text supplied,
    // every variant is written with an explicit banner_enabled=true (never NULL)
    // and banner_text_override=null, so the worker prints the per-post proximity
    // label (TONIGHT / THIS FRIDAY / FRIDAY 17TH JULY).
    for (const row of variantRows) {
      expect(row.banner_enabled).toBe(true);
      expect(row.banner_text_override).toBeNull();
    }
  });

  it('keeps promotion feed and story placements on the same campaign timing', async () => {
    pinClockBeforeOfferEnds();
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null }); // draft lookup
    supabaseMock.enqueueResult({ data: [{ id: 'media-1' }], error: null }); // media ownership
    supabaseMock.enqueueResult({
      data: [{ id: 'media-1', media_type: 'image', derived_variants: { story: 'derived/media-1/story.jpg' } }],
      error: null,
    }); // story media readiness
    supabaseMock.enqueueResult({ data: { id: 'camp-1' }, error: null }); // campaign insert

    (supabaseMock.mock as Record<string, unknown>).select = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'select', args });
      // The content_items insert is the only select that terminates here.
      if (args[0] === 'id, platform') {
        return {
          data: [
            { id: 'ci-feed-fb', platform: 'facebook' },
            { id: 'ci-feed-ig', platform: 'instagram' },
            { id: 'ci-story-fb', platform: 'facebook' },
            { id: 'ci-story-ig', platform: 'instagram' },
          ],
          error: null,
        };
      }
      return supabaseMock.mock;
    });

    (supabaseMock.mock as Record<string, unknown>).upsert = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'upsert', args });
      return Promise.resolve({ error: null });
    });

    (supabaseMock.mock as Record<string, unknown>).delete = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'delete', args });
      return supabaseMock.mock;
    });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'promotion',
      brief: {
        title: "Manager's Special",
        offerSummary: "25% off Gordon's Tropical Passionfruit.",
        startDate: '2026-05-01',
        endDate: '2026-05-31',
        platforms: ['facebook', 'instagram'],
        placements: ['feed', 'story'],
      },
      // Story placement requires media — provide an image so the guard passes.
      selectedMediaIds: ['media-1'],
      slotCopies: [
        {
          slotKey: 'slot-1',
          scheduledAt: '2026-05-23T10:00:00.000Z',
          label: 'Manager special reminder',
          copy: {
            facebook: { body: 'FB promotion copy' },
            instagram: { body: 'IG promotion copy' },
          },
        },
      ],
      platforms: ['facebook', 'instagram'],
      mode: 'schedule',
    });

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(enqueueAndDispatch).toHaveBeenCalledTimes(4);

    const campaignInsertCall = supabaseMock.calls.find((call) => {
      if (call.method !== 'insert') return false;
      const payload = call.args[0] as Record<string, unknown>;
      return payload?.campaign_type === 'promotion';
    });
    expect(campaignInsertCall?.args[0]).toEqual(expect.objectContaining({
      campaign_type: 'promotion',
      metadata: expect.objectContaining({
        placements: ['feed', 'story'],
        endDate: '2026-05-31',
      }),
    }));

    const contentInsertCall = supabaseMock.calls.find((call) => {
      if (call.method !== 'insert') return false;
      const payload = call.args[0];
      return Array.isArray(payload) && Boolean((payload[0] as Record<string, unknown> | undefined)?.prompt_context);
    });
    const contentRows = contentInsertCall?.args[0] as Array<Record<string, unknown>>;
    expect(contentRows.map((row) => `${row.platform}:${row.placement}`)).toEqual([
      'facebook:feed',
      'instagram:feed',
      'facebook:story',
      'instagram:story',
    ]);
    expect(contentRows.every((row) => row.content_type === 'promotion')).toBe(true);
    expect(contentRows.every((row) => (row.prompt_context as Record<string, unknown>).proximityLabel === '1 WEEK LEFT')).toBe(true);

    const variantUpsertCall = supabaseMock.calls.find((call) => call.method === 'upsert');
    const variantRows = variantUpsertCall?.args[0] as Array<Record<string, unknown>>;
    expect(variantRows.map((row) => row.body)).toEqual([
      expect.stringContaining('FB promotion copy'),
      expect.stringContaining('IG promotion copy'),
      '',
      '',
    ]);
  });

  it('creates story-placement rows for a weekly recurring story', async () => {
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null }); // draft lookup
    supabaseMock.enqueueResult({ data: [{ id: 'media-1' }], error: null }); // media ownership
    supabaseMock.enqueueResult({
      data: [{ id: 'media-1', media_type: 'image', derived_variants: { story: 'derived/media-1/story.jpg' } }],
      error: null,
    }); // story media readiness
    supabaseMock.enqueueResult({ data: { id: 'camp-1' }, error: null }); // campaign insert

    (supabaseMock.mock as Record<string, unknown>).select = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'select', args });
      // The content_items insert is the only select that terminates here.
      if (args[0] === 'id, platform') {
        return {
          data: [
            { id: 'ci-story-fb', platform: 'facebook' },
            { id: 'ci-story-ig', platform: 'instagram' },
          ],
          error: null,
        };
      }
      return supabaseMock.mock;
    });

    (supabaseMock.mock as Record<string, unknown>).upsert = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'upsert', args });
      return Promise.resolve({ error: null });
    });

    (supabaseMock.mock as Record<string, unknown>).delete = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'delete', args });
      return supabaseMock.mock;
    });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'weekly_recurring',
      brief: {
        title: 'Friday Specials',
        prompt: 'Weekly food special',
        daysOfWeek: [5],
        time: '18:00',
        endDate: '2026-08-31',
        placement: 'story',
        platforms: ['facebook', 'instagram'],
      },
      selectedMediaIds: ['media-1'],
      slotCopies: [
        {
          slotKey: 'week-1',
          scheduledAt: '2026-07-03T18:00:00.000Z',
          label: 'Week 1',
          copy: {
            facebook: { body: 'FB story copy' },
            instagram: { body: 'IG story copy' },
          },
        },
      ],
      platforms: ['facebook', 'instagram'],
      mode: 'schedule',
    });

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    // One slot x story placement x 2 platforms = 2 jobs
    expect(enqueueAndDispatch).toHaveBeenCalledTimes(2);

    const contentInsertCall = supabaseMock.calls.find((call) => {
      if (call.method !== 'insert') return false;
      const payload = call.args[0];
      return Array.isArray(payload) && Boolean((payload[0] as Record<string, unknown> | undefined)?.prompt_context);
    });
    const contentRows = contentInsertCall?.args[0] as Array<Record<string, unknown>>;
    expect(contentRows.map((row) => `${row.platform}:${row.placement}`)).toEqual([
      'facebook:story',
      'instagram:story',
    ]);
    expect(contentRows.every((row) => row.content_type === 'weekly_recurring')).toBe(true);

    // Stories carry no body text
    const variantUpsertCall = supabaseMock.calls.find((call) => call.method === 'upsert');
    const variantRows = variantUpsertCall?.args[0] as Array<Record<string, unknown>>;
    expect(variantRows.map((row) => row.body)).toEqual(['', '']);
  });

  it('persists per-post overlay text and enables the banner when supplied', async () => {
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null }); // draft lookup
    supabaseMock.enqueueResult({ data: [{ id: 'media-1' }], error: null }); // media ownership
    supabaseMock.enqueueResult({ data: { id: 'camp-1' }, error: null }); // campaign insert

    (supabaseMock.mock as Record<string, unknown>).select = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'select', args });
      // The content_items insert is the only select that terminates here.
      if (args[0] === 'id, platform') {
        return {
          data: [
            { id: 'ci-1', platform: 'facebook' },
            { id: 'ci-2', platform: 'instagram' },
          ],
          error: null,
        };
      }
      return supabaseMock.mock;
    });
    (supabaseMock.mock as Record<string, unknown>).upsert = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'upsert', args });
      return Promise.resolve({ error: null });
    });
    (supabaseMock.mock as Record<string, unknown>).delete = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'delete', args });
      return supabaseMock.mock;
    });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'event',
      brief: { title: 'Quiz', eventName: 'Quiz', platforms: ['facebook', 'instagram'], eventDate: '2026-06-15', eventTime: '19:00', placements: ['feed'] },
      selectedMediaIds: ['media-1'],
      slotCopies: [
        {
          slotKey: 'slot-1',
          scheduledAt: '2026-06-14T10:00:00.000Z',
          label: 'x',
          copy: { facebook: { body: 'FB' }, instagram: { body: 'IG' } },
          // Lowercase with a pound sign — must be normalised (uppercased) and accepted.
          bannerTextOverride: '£5 pints',
        },
      ],
      platforms: ['facebook', 'instagram'],
      mode: 'schedule',
    });

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    const variantUpsertCall = supabaseMock.calls.find((call) => call.method === 'upsert');
    const variantRows = variantUpsertCall?.args[0] as Array<Record<string, unknown>>;
    expect(variantRows.length).toBe(2);
    for (const row of variantRows) {
      expect(row.banner_enabled).toBe(true);
      expect(row.banner_text_override).toBe('£5 PINTS');
    }
  });

  // -------------------------------------------------------------------------
  // Events post to the feed and as a story on the same day
  // -------------------------------------------------------------------------

  it('refuses an event post before the last event of its type has finished, before writing anything', async () => {
    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'event',
      brief: {
        title: 'Sleigh My Name',
        eventName: 'Sleigh My Name',
        platforms: ['facebook'],
        eventDate: '2026-12-11',
        eventTime: '19:00',
        placements: ['feed'],
        promotionWindow: { opensOn: '2026-11-14', afterEvent: 'Sequins & Showstoppers', afterDate: '2026-11-13', category: 'Music Bingo' },
      },
      selectedMediaIds: [],
      slotCopies: [
        { slotKey: 'early', scheduledAt: '2026-11-13T11:00:00.000Z', copy: { facebook: { body: 'Early' }, instagram: { body: 'Early' } } },
        { slotKey: 'fine', scheduledAt: '2026-11-20T11:00:00.000Z', copy: { facebook: { body: 'Fine' }, instagram: { body: 'Fine' } } },
      ],
      platforms: ['facebook'],
      mode: 'schedule',
    });

    expect(result).toEqual({
      error: 'Sleigh My Name can be promoted from Saturday 14th November, after Sequins & Showstoppers on Friday 13th November.',
    });
    expect(supabaseMock.calls.some((call) => call.method === 'insert')).toBe(false);
    expect(enqueueAndDispatch).not.toHaveBeenCalled();
  });

  it('creates a feed post and a story per platform for every event slot', async () => {
    // One slot, two platforms, two placements = four content items. The story
    // rows carry no body: a story is the artwork, not the copy.
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null }); // draft lookup
    supabaseMock.enqueueResult({ data: [{ id: 'media-1' }], error: null }); // media ownership
    supabaseMock.enqueueResult({
      data: [{ id: 'media-1', media_type: 'image', derived_variants: { story: 'derived/media-1/story.jpg' } }],
      error: null,
    }); // story media readiness
    supabaseMock.enqueueResult({ data: { id: 'camp-1' }, error: null }); // campaign insert
    supabaseMock.enqueueResult({ data: [], error: null }); // provenance lookup

    (supabaseMock.mock as Record<string, unknown>).select = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'select', args });
      if (args[0] === 'id, platform') {
        return {
          data: [
            { id: 'ci-1', platform: 'facebook' },
            { id: 'ci-2', platform: 'instagram' },
            { id: 'ci-3', platform: 'facebook' },
            { id: 'ci-4', platform: 'instagram' },
          ],
          error: null,
        };
      }
      return supabaseMock.mock;
    });
    (supabaseMock.mock as Record<string, unknown>).upsert = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'upsert', args });
      return Promise.resolve({ error: null });
    });
    (supabaseMock.mock as Record<string, unknown>).delete = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'delete', args });
      return supabaseMock.mock;
    });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'event',
      brief: {
        title: 'Quiz Night',
        eventName: 'Quiz Night',
        platforms: ['facebook', 'instagram'],
        eventDate: '2026-06-15',
        eventTime: '19:00',
        placements: ['feed', 'story'],
      },
      selectedMediaIds: ['media-1'],
      slotCopies: [
        {
          slotKey: 'event-day',
          scheduledAt: '2026-06-15T06:00:00.000Z',
          label: 'Event day',
          copy: { facebook: { body: 'FB' }, instagram: { body: 'IG' } },
        },
      ],
      platforms: ['facebook', 'instagram'],
      mode: 'schedule',
    });

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);

    const contentInsert = supabaseMock.calls.find(
      (call) => call.method === 'insert' && Array.isArray(call.args[0]) &&
        (call.args[0] as Array<Record<string, unknown>>)[0]?.placement !== undefined,
    );
    const rows = contentInsert?.args[0] as Array<Record<string, unknown>>;

    expect(rows.map((row) => `${row.platform}:${row.placement}`)).toEqual([
      'facebook:feed',
      'instagram:feed',
      'facebook:story',
      'instagram:story',
    ]);

    // The story shares the post's timing, so both land together on the day.
    expect(new Set(rows.map((row) => row.scheduled_for))).toEqual(
      new Set(['2026-06-15T06:00:00.000Z']),
    );
  });

  it('does not reject a multi-image event feed post just because a story is included', async () => {
    // The story row takes only the first asset, so the strict "exactly one
    // image" story rule must not apply to a mixed batch, or a two-image feed
    // post would write nothing at all.
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null });
    supabaseMock.enqueueResult({ data: [{ id: 'media-1' }, { id: 'media-2' }], error: null });
    supabaseMock.enqueueResult({
      data: [{ id: 'media-1', media_type: 'image', derived_variants: { story: 'derived/media-1/story.jpg' } }],
      error: null,
    });
    supabaseMock.enqueueResult({ data: { id: 'camp-1' }, error: null });
    supabaseMock.enqueueResult({ data: [], error: null });

    (supabaseMock.mock as Record<string, unknown>).select = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'select', args });
      if (args[0] === 'id, platform') {
        return { data: [{ id: 'ci-1', platform: 'facebook' }, { id: 'ci-2', platform: 'facebook' }], error: null };
      }
      return supabaseMock.mock;
    });
    (supabaseMock.mock as Record<string, unknown>).upsert = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'upsert', args });
      return Promise.resolve({ error: null });
    });
    (supabaseMock.mock as Record<string, unknown>).delete = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'delete', args });
      return supabaseMock.mock;
    });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'event',
      brief: {
        title: 'Quiz Night', eventName: 'Quiz Night', platforms: ['facebook'],
        eventDate: '2026-06-15', eventTime: '19:00', placements: ['feed', 'story'],
      },
      selectedMediaIds: ['media-1', 'media-2'],
      slotCopies: [{
        slotKey: 'event-day',
        scheduledAt: '2026-06-15T06:00:00.000Z',
        label: 'Event day',
        copy: { facebook: { body: 'FB' }, instagram: { body: 'IG' } },
      }],
      platforms: ['facebook'],
      mode: 'schedule',
    });

    expect(result.error).toBeUndefined();

    const variantUpsert = supabaseMock.calls.find((call) => call.method === 'upsert');
    const variants = variantUpsert?.args[0] as Array<Record<string, unknown>>;
    // Feed keeps both images; the story takes only the first.
    expect(variants[0]?.media_ids).toEqual(['media-1', 'media-2']);
    expect(variants[1]?.media_ids).toEqual(['media-1']);
  });

  // -------------------------------------------------------------------------
  // Automatic date banner on event posts
  //
  // Every event post gets the date strip, whatever its media. Artwork imported
  // from the management app was briefly exempt on the grounds that it carries
  // its own date, which took the strip off every event post once artwork import
  // became the normal way to attach an image. The strip prints a proximity
  // label rather than a date, so no static artwork can replace it.
  // -------------------------------------------------------------------------

  /** Queue the terminal results for one event batch. */
  function stubBatchChain(ownedIds: string[]) {
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null }); // draft lookup
    supabaseMock.enqueueResult({ data: ownedIds.map((id) => ({ id })), error: null }); // media ownership
    supabaseMock.enqueueResult({ data: { id: 'camp-1' }, error: null }); // campaign insert

    (supabaseMock.mock as Record<string, unknown>).select = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'select', args });
      if (args[0] === 'id, platform') {
        return { data: [{ id: 'ci-1', platform: 'facebook' }], error: null };
      }
      return supabaseMock.mock;
    });
    (supabaseMock.mock as Record<string, unknown>).upsert = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'upsert', args });
      return Promise.resolve({ error: null });
    });
    (supabaseMock.mock as Record<string, unknown>).delete = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'delete', args });
      return supabaseMock.mock;
    });
  }

  async function runEventBatch(mediaIds: string[], bannerTextOverride?: string) {
    const { createScheduledBatch } = await import('@/app/actions/content');
    return createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'event',
      brief: { title: 'Quiz', eventName: 'Quiz', platforms: ['facebook'], eventDate: '2026-06-15', eventTime: '19:00', placements: ['feed'] },
      selectedMediaIds: mediaIds,
      slotCopies: [
        {
          slotKey: 'slot-1',
          scheduledAt: '2026-06-14T10:00:00.000Z',
          label: 'x',
          copy: { facebook: { body: 'FB' }, instagram: { body: 'IG' } },
          ...(bannerTextOverride ? { bannerTextOverride } : {}),
        },
      ],
      platforms: ['facebook'],
      mode: 'schedule',
    });
  }

  function variantRows() {
    const call = supabaseMock.calls.find((c) => c.method === 'upsert');
    return call?.args[0] as Array<Record<string, unknown>>;
  }

  it('keeps the automatic date strip on imported event artwork (regression)', async () => {
    // The case that silently took the strip off a month of scheduled posts.
    stubBatchChain(['media-1', 'media-2']);

    const result = await runEventBatch(['media-1', 'media-2']);

    expect(result.success).toBe(true);
    for (const row of variantRows()) {
      expect(row.banner_enabled).toBe(true);
      // No typed text: null means the worker prints the computed label.
      expect(row.banner_text_override).toBeNull();
    }
  });

  it('keeps the strip when the post mixes imported artwork with an uploaded image', async () => {
    stubBatchChain(['media-1', 'media-2']);

    await runEventBatch(['media-1', 'media-2']);

    expect(variantRows().every((row) => row.banner_enabled === true)).toBe(true);
  });

  it('keeps the strip on an event post with no media at all', async () => {
    stubBatchChain([]);

    await runEventBatch([]);

    expect(variantRows().every((row) => row.banner_enabled === true)).toBe(true);
  });

  it('still honours typed overlay text on an event post', async () => {
    stubBatchChain(['media-1']);

    await runEventBatch(['media-1'], 'LAST FEW TICKETS');

    for (const row of variantRows()) {
      expect(row.banner_enabled).toBe(true);
      expect(row.banner_text_override).toBe('LAST FEW TICKETS');
    }
  });

  it('rejects the batch when overlay text contains disallowed characters', async () => {
    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'event',
      brief: { title: 'Quiz', eventName: 'Quiz', platforms: ['facebook'], eventDate: '2026-06-15', eventTime: '19:00', placements: ['feed'] },
      selectedMediaIds: ['media-1'],
      slotCopies: [
        {
          slotKey: 'slot-1',
          scheduledAt: '2026-06-14T10:00:00.000Z',
          copy: { facebook: { body: 'FB' }, instagram: { body: 'IG' } },
          bannerTextOverride: 'QUIZ \u{1F389}',
        },
      ],
      platforms: ['facebook'],
      mode: 'schedule',
    });

    expect(result.success).toBeUndefined();
    expect(result.error).toBeTruthy();
    // The overlay gate runs before any writes, so nothing is inserted/upserted.
    expect(supabaseMock.calls.some((c) => c.method === 'insert' || c.method === 'upsert')).toBe(false);
  });

  it('persists an overlay on story placements when text is supplied', async () => {
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null }); // draft lookup
    supabaseMock.enqueueResult({ data: [{ id: 'media-1' }], error: null }); // ownership
    supabaseMock.enqueueResult({
      data: [{ id: 'media-1', media_type: 'image', derived_variants: { story: 'derived/media-1/story.jpg' } }],
      error: null,
    }); // story readiness
    supabaseMock.enqueueResult({ data: { id: 'camp-1' }, error: null }); // campaign insert

    (supabaseMock.mock as Record<string, unknown>).select = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'select', args });
      // The content_items insert is the only select that terminates here.
      if (args[0] === 'id, platform') {
        return {
          data: [
            { id: 'ci-story-fb', platform: 'facebook' },
            { id: 'ci-story-ig', platform: 'instagram' },
          ],
          error: null,
        };
      }
      return supabaseMock.mock;
    });
    (supabaseMock.mock as Record<string, unknown>).upsert = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'upsert', args });
      return Promise.resolve({ error: null });
    });
    (supabaseMock.mock as Record<string, unknown>).delete = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'delete', args });
      return supabaseMock.mock;
    });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'weekly_recurring',
      brief: { title: 'Friday Specials', prompt: 'Weekly food special', daysOfWeek: [5], time: '18:00', endDate: '2026-08-31', placement: 'story', platforms: ['facebook', 'instagram'] },
      selectedMediaIds: ['media-1'],
      slotCopies: [
        {
          slotKey: 'week-1',
          scheduledAt: '2026-07-03T18:00:00.000Z',
          label: 'Week 1',
          copy: { facebook: { body: 'FB' }, instagram: { body: 'IG' } },
          bannerTextOverride: '£5 PINTS',
        },
      ],
      platforms: ['facebook', 'instagram'],
      mode: 'schedule',
    });

    expect(result.error).toBeUndefined();
    const variantRows = supabaseMock.calls.find((call) => call.method === 'upsert')?.args[0] as Array<Record<string, unknown>>;
    expect(variantRows.length).toBe(2);
    for (const row of variantRows) {
      expect(row.banner_enabled).toBe(true);
      expect(row.banner_text_override).toBe('£5 PINTS');
    }
  });

  it('writes an explicit banner_enabled false for a non-event story with no overlay text', async () => {
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null });
    supabaseMock.enqueueResult({ data: [{ id: 'media-1' }], error: null });
    supabaseMock.enqueueResult({
      data: [{ id: 'media-1', media_type: 'image', derived_variants: { story: 'derived/media-1/story.jpg' } }],
      error: null,
    });

    (supabaseMock.mock as Record<string, unknown>).select = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'select', args });
      if (args[0] === 'id, platform') {
        return { data: [{ id: 'ci-story-ig', platform: 'instagram' }], error: null };
      }
      return supabaseMock.mock;
    });
    (supabaseMock.mock as Record<string, unknown>).upsert = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'upsert', args });
      return Promise.resolve({ error: null });
    });
    (supabaseMock.mock as Record<string, unknown>).delete = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'delete', args });
      return supabaseMock.mock;
    });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'story',
      brief: { title: 'Quiz night', prompt: 'Quiz night', placement: 'story', platforms: ['instagram'] },
      selectedMediaIds: ['media-1'],
      slotCopies: [
        { slotKey: 'slot-1', scheduledAt: '2026-08-01T18:00:00.000Z', copy: { facebook: { body: '' }, instagram: { body: '' } } },
      ],
      platforms: ['instagram'],
      mode: 'schedule',
    });

    expect(result.error).toBeUndefined();
    const variantRows = supabaseMock.calls.find((call) => call.method === 'upsert')?.args[0] as Array<Record<string, unknown>>;
    for (const row of variantRows) {
      expect(row.banner_enabled).toBe(false);
      expect(row.banner_text_override).toBeNull();
    }
  });

  it('auto-enables the proximity label on an event story with no overlay text', async () => {
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null });
    supabaseMock.enqueueResult({ data: [{ id: 'media-1' }], error: null });
    supabaseMock.enqueueResult({
      data: [{ id: 'media-1', media_type: 'image', derived_variants: { story: 'derived/media-1/story.jpg' } }],
      error: null,
    });
    supabaseMock.enqueueResult({ data: { id: 'camp-1' }, error: null });

    (supabaseMock.mock as Record<string, unknown>).select = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'select', args });
      if (args[0] === 'id, platform') {
        return { data: [{ id: 'ci-story-ig', platform: 'instagram' }], error: null };
      }
      return supabaseMock.mock;
    });
    (supabaseMock.mock as Record<string, unknown>).upsert = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'upsert', args });
      return Promise.resolve({ error: null });
    });
    (supabaseMock.mock as Record<string, unknown>).delete = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'delete', args });
      return supabaseMock.mock;
    });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'event',
      brief: {
        title: 'Quiz Night',
        eventName: 'Quiz Night',
        prompt: 'Quiz',
        eventDate: '2026-08-07',
        eventTime: '19:00',
        placements: ['story'],
        platforms: ['instagram'],
      },
      selectedMediaIds: ['media-1'],
      slotCopies: [
        { slotKey: 'slot-1', scheduledAt: '2026-08-01T18:00:00.000Z', copy: { facebook: { body: '' }, instagram: { body: '' } } },
      ],
      platforms: ['instagram'],
      mode: 'schedule',
    });

    expect(result.error).toBeUndefined();
    const variantRows = supabaseMock.calls.find((call) => call.method === 'upsert')?.args[0] as Array<Record<string, unknown>>;
    for (const row of variantRows) {
      expect(row.banner_enabled).toBe(true);
      expect(row.banner_text_override).toBeNull();
    }
  });

  it('rejects a weekly recurring story with no media before scheduling', async () => {
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'weekly_recurring',
      brief: {
        title: 'Friday Specials',
        prompt: 'Weekly food special',
        daysOfWeek: [5],
        time: '18:00',
        endDate: '2026-08-31',
        placement: 'story',
        platforms: ['facebook', 'instagram'],
      },
      selectedMediaIds: [],
      slotCopies: [
        {
          slotKey: 'week-1',
          scheduledAt: '2026-07-03T18:00:00.000Z',
          label: 'Week 1',
          copy: {
            facebook: { body: '' },
            instagram: { body: '' },
          },
        },
      ],
      platforms: ['facebook', 'instagram'],
      mode: 'schedule',
    });

    expect(result.success).toBeUndefined();
    expect(result.error).toMatch(/require one processed image/i);
    // Guard fires before any campaign/content insert
    expect(enqueueAndDispatch).not.toHaveBeenCalled();
  });

  it('rejects media ids that do not belong to the account', async () => {
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null }); // draft lookup
    // ownership lookup returns only one of the two submitted ids
    supabaseMock.enqueueResult({ data: [{ id: 'media-1' }], error: null });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'instant_post',
      brief: { title: 'Quiz night', prompt: 'Quiz night', publishMode: 'schedule', platforms: ['facebook'] },
      selectedMediaIds: ['media-1', 'media-someone-elses'],
      slotCopies: [
        {
          slotKey: 'now',
          scheduledAt: '2026-08-01T18:00:00.000Z',
          copy: { facebook: { body: 'FB' }, instagram: { body: 'IG' } },
        },
      ],
      platforms: ['facebook'],
      mode: 'schedule',
    });

    expect(result.error).toBe('One or more selected images are not available. Reselect your media.');
    expect(supabaseMock.calls.find((call) => call.method === 'upsert')).toBeUndefined();
  });

  it('rejects a story slot with two images', async () => {
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null });
    supabaseMock.enqueueResult({ data: [{ id: 'media-1' }, { id: 'media-2' }], error: null });
    supabaseMock.enqueueResult({
      data: [
        { id: 'media-1', media_type: 'image', derived_variants: { story: 'derived/media-1/story.jpg' } },
        { id: 'media-2', media_type: 'image', derived_variants: { story: 'derived/media-2/story.jpg' } },
      ],
      error: null,
    });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'story',
      brief: { title: 'Quiz night', prompt: 'Quiz night', placement: 'story', platforms: ['instagram'] },
      selectedMediaIds: ['media-1', 'media-2'],
      slotCopies: [
        { slotKey: 'slot-1', scheduledAt: '2026-08-01T18:00:00.000Z', copy: { facebook: { body: '' }, instagram: { body: '' } } },
      ],
      platforms: ['instagram'],
      mode: 'schedule',
    });

    expect(result.error).toContain('Stories can only include one image.');
    expect(supabaseMock.calls.find((call) => call.method === 'upsert')).toBeUndefined();
  });

  it('rejects a story slot whose image has no story derivative', async () => {
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null });
    supabaseMock.enqueueResult({ data: [{ id: 'media-1' }], error: null });
    supabaseMock.enqueueResult({
      data: [{ id: 'media-1', media_type: 'image', derived_variants: {} }],
      error: null,
    });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'story',
      brief: { title: 'Quiz night', prompt: 'Quiz night', placement: 'story', platforms: ['instagram'] },
      selectedMediaIds: ['media-1'],
      slotCopies: [
        { slotKey: 'slot-1', scheduledAt: '2026-08-01T18:00:00.000Z', copy: { facebook: { body: '' }, instagram: { body: '' } } },
      ],
      platforms: ['instagram'],
      mode: 'schedule',
    });

    expect(result.error).toContain('Story image is still processing.');
  });

  it('rejects a story slot whose media is a video', async () => {
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null });
    supabaseMock.enqueueResult({ data: [{ id: 'media-1' }], error: null });
    supabaseMock.enqueueResult({
      data: [{ id: 'media-1', media_type: 'video', derived_variants: { story: 'derived/media-1/story.mp4' } }],
      error: null,
    });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'story',
      brief: { title: 'Quiz night', prompt: 'Quiz night', placement: 'story', platforms: ['instagram'] },
      selectedMediaIds: ['media-1'],
      slotCopies: [
        { slotKey: 'slot-1', scheduledAt: '2026-08-01T18:00:00.000Z', copy: { facebook: { body: '' }, instagram: { body: '' } } },
      ],
      platforms: ['instagram'],
      mode: 'schedule',
    });

    expect(result.error).toContain('Stories only support images.');
  });

  it('gives the feed variant every image and the story variant only the first', async () => {
    pinClockBeforeOfferEnds();
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null }); // draft lookup
    supabaseMock.enqueueResult({ data: [{ id: 'media-1' }, { id: 'media-2' }], error: null }); // ownership
    supabaseMock.enqueueResult({
      data: [{ id: 'media-1', media_type: 'image', derived_variants: { story: 'derived/media-1/story.jpg' } }],
      error: null,
    }); // story readiness: only the first asset reaches the story row
    supabaseMock.enqueueResult({ data: { id: 'camp-1' }, error: null }); // campaign insert

    (supabaseMock.mock as Record<string, unknown>).select = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'select', args });
      if (args[0] === 'id, platform') {
        return {
          data: [
            { id: 'ci-feed-ig', platform: 'instagram' },
            { id: 'ci-story-ig', platform: 'instagram' },
          ],
          error: null,
        };
      }
      return supabaseMock.mock;
    });
    (supabaseMock.mock as Record<string, unknown>).upsert = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'upsert', args });
      return Promise.resolve({ error: null });
    });
    (supabaseMock.mock as Record<string, unknown>).delete = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'delete', args });
      return supabaseMock.mock;
    });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'promotion',
      brief: {
        title: 'Two for one',
        offerSummary: 'Two for one on all cocktails.',
        startDate: '2026-05-01',
        endDate: '2026-05-31',
        platforms: ['instagram'],
        placements: ['feed', 'story'],
      },
      selectedMediaIds: ['media-1', 'media-2'],
      slotCopies: [
        {
          slotKey: 'slot-1',
          scheduledAt: '2026-05-23T10:00:00.000Z',
          label: 'Promo reminder',
          copy: { facebook: { body: 'FB promo' }, instagram: { body: 'IG promo' } },
        },
      ],
      platforms: ['instagram'],
      mode: 'schedule',
    });

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);

    const contentRows = supabaseMock.calls.find((call) => {
      if (call.method !== 'insert') return false;
      const payload = call.args[0];
      return Array.isArray(payload) && Boolean((payload[0] as Record<string, unknown> | undefined)?.prompt_context);
    })?.args[0] as Array<Record<string, unknown>>;
    expect(contentRows.map((row) => row.placement)).toEqual(['feed', 'story']);

    const variantRows = supabaseMock.calls.find((call) => call.method === 'upsert')?.args[0] as Array<Record<string, unknown>>;
    expect(variantRows[0]?.media_ids).toEqual(['media-1', 'media-2']);
    expect(variantRows[1]?.media_ids).toEqual(['media-1']);

    // Attachments are per content item, so the story item's attachments must
    // mirror its variant rather than the whole batch selection.
    const attachmentRows = supabaseMock.calls.find((call) => {
      if (call.method !== 'insert') return false;
      const payload = call.args[0];
      return Array.isArray(payload) && Boolean((payload[0] as Record<string, unknown> | undefined)?.media_id);
    })?.args[0] as Array<Record<string, unknown>>;
    expect(attachmentRows).toEqual([
      { content_item_id: 'ci-feed-ig', media_id: 'media-1', position: 0 },
      { content_item_id: 'ci-feed-ig', media_id: 'media-2', position: 1 },
      { content_item_id: 'ci-story-ig', media_id: 'media-1', position: 0 },
    ]);
  });

  it('rejects a mixed batch whose first asset is a video', async () => {
    pinClockBeforeOfferEnds();
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null }); // draft lookup
    supabaseMock.enqueueResult({ data: [{ id: 'video-1' }, { id: 'media-2' }], error: null }); // ownership
    supabaseMock.enqueueResult({
      data: [{ id: 'video-1', media_type: 'video', derived_variants: { story: 'derived/video-1/story.mp4' } }],
      error: null,
    }); // story readiness for the first asset only

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'promotion',
      brief: {
        title: 'Two for one',
        offerSummary: 'Two for one on all cocktails.',
        startDate: '2026-05-01',
        endDate: '2026-05-31',
        platforms: ['instagram'],
        placements: ['feed', 'story'],
      },
      selectedMediaIds: ['video-1', 'media-2'],
      slotCopies: [
        {
          slotKey: 'slot-1',
          scheduledAt: '2026-05-23T10:00:00.000Z',
          copy: { facebook: { body: 'FB promo' }, instagram: { body: 'IG promo' } },
        },
      ],
      platforms: ['instagram'],
      mode: 'schedule',
    });

    expect(result.error).toBe('Stories only support images.');
    expect(enqueueAndDispatch).not.toHaveBeenCalled();
  });

  it('rejects a mixed batch whose first asset has no story derivative', async () => {
    pinClockBeforeOfferEnds();
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null }); // draft lookup
    supabaseMock.enqueueResult({ data: [{ id: 'media-1' }, { id: 'media-2' }], error: null }); // ownership
    supabaseMock.enqueueResult({
      data: [{ id: 'media-1', media_type: 'image', derived_variants: {} }],
      error: null,
    }); // story readiness for the first asset only

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'promotion',
      brief: {
        title: 'Two for one',
        offerSummary: 'Two for one on all cocktails.',
        startDate: '2026-05-01',
        endDate: '2026-05-31',
        platforms: ['instagram'],
        placements: ['feed', 'story'],
      },
      selectedMediaIds: ['media-1', 'media-2'],
      slotCopies: [
        {
          slotKey: 'slot-1',
          scheduledAt: '2026-05-23T10:00:00.000Z',
          copy: { facebook: { body: 'FB promo' }, instagram: { body: 'IG promo' } },
        },
      ],
      platforms: ['instagram'],
      mode: 'schedule',
    });

    expect(result.error).toBe('Story image is still processing. Wait for derivatives or choose another image.');
    expect(enqueueAndDispatch).not.toHaveBeenCalled();
  });

  it('accepts event campaigns that request both post and story placements', async () => {
    // This used to be refused outright by a server-side guard. Events now post
    // to the feed and as a story on the same day, so the guard is gone and the
    // only remaining rule is that a placement has to be publishable somewhere.
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null }); // draft lookup
    supabaseMock.enqueueResult({ data: [{ id: 'media-1' }], error: null }); // media ownership
    supabaseMock.enqueueResult({
      data: [{ id: 'media-1', media_type: 'image', derived_variants: { story: 'derived/media-1/story.jpg' } }],
      error: null,
    }); // story media readiness
    supabaseMock.enqueueResult({ data: { id: 'camp-1' }, error: null }); // campaign insert
    supabaseMock.enqueueResult({ data: [], error: null }); // provenance lookup

    (supabaseMock.mock as Record<string, unknown>).select = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'select', args });
      if (args[0] === 'id, platform') {
        return {
          data: [
            { id: 'ci-1', platform: 'facebook' },
            { id: 'ci-2', platform: 'instagram' },
            { id: 'ci-3', platform: 'facebook' },
            { id: 'ci-4', platform: 'instagram' },
          ],
          error: null,
        };
      }
      return supabaseMock.mock;
    });
    (supabaseMock.mock as Record<string, unknown>).upsert = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'upsert', args });
      return Promise.resolve({ error: null });
    });
    (supabaseMock.mock as Record<string, unknown>).delete = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'delete', args });
      return supabaseMock.mock;
    });

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'event',
      brief: {
        title: 'Quiz Night',
        eventName: 'Quiz Night',
        eventDate: '2026-06-15',
        eventTime: '19:00',
        platforms: ['facebook', 'instagram'],
        placements: ['feed', 'story'],
      },
      selectedMediaIds: ['media-1'],
      slotCopies: [
        {
          slotKey: 'slot-1',
          scheduledAt: '2026-06-14T10:00:00.000Z',
          copy: {
            facebook: { body: 'FB event copy' },
            instagram: { body: 'IG event copy' },
          },
        },
      ],
      platforms: ['facebook', 'instagram'],
      mode: 'schedule',
    });

    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
    expect(enqueueAndDispatch).toHaveBeenCalledTimes(4);
  });

  it('rolls back all created rows when enqueue fails mid-batch', async () => {
    // 1. Draft lookup
    supabaseMock.enqueueResult({ data: { id: 'draft-1' }, error: null });
    // 2. Campaign insert
    supabaseMock.enqueueResult({ data: { id: 'camp-1' }, error: null });

    // Override select for content_items insert result
    let selectCallCount = 0;
    (supabaseMock.mock as Record<string, unknown>).select = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'select', args });
      selectCallCount++;
      if (selectCallCount === 3) {
        return {
          data: [
            { id: 'ci-1', platform: 'facebook' },
            { id: 'ci-2', platform: 'instagram' },
          ],
          error: null,
        };
      }
      return supabaseMock.mock;
    });

    // Variant upsert
    let upsertCallCount = 0;
    (supabaseMock.mock as Record<string, unknown>).upsert = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'upsert', args });
      upsertCallCount++;
      if (upsertCallCount === 1) {
        return Promise.resolve({ error: null });
      }
      return supabaseMock.mock;
    });

    // Delete and .in() for rollback — make them resolve
    (supabaseMock.mock as Record<string, unknown>).delete = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'delete', args });
      return supabaseMock.mock;
    });
    (supabaseMock.mock as Record<string, unknown>).in = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'in', args });
      return Promise.resolve({ error: null });
    });

    // Make the second enqueue call fail
    vi.mocked(enqueueAndDispatch)
      .mockResolvedValueOnce({ jobId: 'job-1', dispatched: false })
      .mockRejectedValueOnce(new Error('QStash timeout'));

    const { createScheduledBatch } = await import('@/app/actions/content');

    const result = await createScheduledBatch({
      draftContentId: 'draft-1',
      contentType: 'event',
      brief: { title: 'Test Event', eventName: 'Test Event', platforms: ['facebook', 'instagram'], eventDate: '2026-06-15', eventTime: '19:00', placements: ['feed'] },
      selectedMediaIds: [],
      slotCopies: [
        {
          slotKey: 'slot-1',
          scheduledAt: '2026-06-14T10:00:00.000Z',
          copy: {
            facebook: { body: 'FB1' },
            instagram: { body: 'IG1' },
          },
        },
      ],
      platforms: ['facebook', 'instagram'],
      mode: 'schedule',
    });

    // Must return a hard error with no contentItemIds
    expect(result.error).toBe('We could not schedule your posts, so nothing was scheduled. Please try again.');
    expect(result.contentItemIds).toBeUndefined();
    expect(result.success).toBeUndefined();

    // Verify rollback was attempted — delete calls should be present
    const deleteCalls = supabaseMock.calls.filter((c) => c.method === 'delete');
    expect(deleteCalls.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// getCalendarItemsAction — account scoping (A3)
// ---------------------------------------------------------------------------

describe('getCalendarItemsAction', () => {
  let supabaseMock: ReturnType<typeof createChainMock>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();

    supabaseMock = createChainMock();

    // Override order to return terminal result (list query doesn't use single())
    (supabaseMock.mock as Record<string, unknown>).order = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'order', args });
      return Promise.resolve({ data: [], error: null });
    });

    vi.mocked(requireAuthContext).mockResolvedValue({
      supabase: supabaseMock.mock as never,
      accountId: 'acc-1',
      activeAccountId: 'acc-1',
      brands: [{ accountId: 'acc-1', name: 'Test', timezone: 'Europe/London', features: { paidAds: false, tournaments: false, managementImport: false, googlePosts: false, linkedin: false, pinterest: false }, role: 'owner', joinedAt: null }],
      isSuperAdmin: false,
    features: { paidAds: false, tournaments: false, managementImport: false, googlePosts: false, linkedin: false, pinterest: false },
    role: 'owner',
      user: { id: 'user-1', email: 'test@test.com', accountId: 'acc-1', activeAccountId: 'acc-1', businessName: 'Test', timezone: 'Europe/London', brands: [{ accountId: 'acc-1', name: 'Test', timezone: 'Europe/London', features: { paidAds: false, tournaments: false, managementImport: false, googlePosts: false, linkedin: false, pinterest: false }, role: 'owner', joinedAt: null }], isSuperAdmin: false } as never,
    });
  });

  it('filters by account_id to prevent cross-account leakage', async () => {
    const { getCalendarItemsAction } = await import('@/app/actions/content');
    await getCalendarItemsAction('2026-06-01', '2026-06-30');

    expect(supabaseMock.hasEqCall('account_id', 'acc-1')).toBe(true);
  });

  it('filters out soft-deleted posts from the schedule calendar', async () => {
    (supabaseMock.mock as Record<string, unknown>).order = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'order', args });
      return Promise.resolve({
        data: [
          {
            id: 'active-1',
            platform: 'facebook',
            status: 'scheduled',
            placement: 'feed',
            campaign_name: 'Active post',
            scheduled_for: '2026-06-15T10:00:00.000Z',
            scheduled_at: null,
            deleted_at: null,
            content_media_attachments: [],
          },
          {
            id: 'deleted-1',
            platform: 'instagram',
            status: 'scheduled',
            placement: 'feed',
            campaign_name: 'Deleted post',
            scheduled_for: '2026-06-16T10:00:00.000Z',
            scheduled_at: null,
            deleted_at: '2026-06-01T10:00:00.000Z',
            content_media_attachments: [],
          },
        ],
        error: null,
      });
    });

    (supabaseMock.mock as Record<string, unknown>).storage = {
      from: vi.fn(() => ({
        createSignedUrls: vi.fn().mockResolvedValue({ data: [], error: null }),
      })),
    };

    const { getCalendarItemsAction } = await import('@/app/actions/content');
    const result = await getCalendarItemsAction(
      '2026-06-01T00:00:00.000Z',
      '2026-06-30T23:59:59.999Z',
    );

    expect(supabaseMock.calls).toContainEqual({ method: 'is', args: ['deleted_at', null] });
    expect(result.data?.map((item) => item.id)).toEqual(['active-1']);
  });

  it.each(['facebook', 'instagram'])('uses story artwork for %s while retaining feed originals', async (platform) => {
    const rows = ['feed', 'story'].map((placement) => ({
      id: placement, platform, placement, status: 'posted',
      scheduled_for: '2026-06-15T06:00:00.000Z',
      content_media_attachments: [{ media_id: 'media-1', position: 0,
        media_library: { id: 'media-1', file_url: 'uploads/square.jpg', file_type: 'image/jpeg' } }],
    }));
    supabaseMock.mock.order = vi.fn().mockResolvedValue({ data: rows, error: null });
    supabaseMock.enqueueResult({ data: [{ id: 'media-1', storage_path: 'uploads/square.jpg',
      media_type: 'image', derived_variants: { story: 'derived/story.jpg', square: 'derived/square.jpg' } }], error: null });
    const createSignedUrls = vi.fn(async (paths: string[]) => ({
      data: paths.map((path) => ({ path, signedUrl: `https://signed.example.com/${path}`, error: null })), error: null,
    }));
    supabaseMock.mock.storage = { from: vi.fn(() => ({ createSignedUrls })) };

    const { getCalendarItemsAction } = await import('@/app/actions/content');
    const result = await getCalendarItemsAction('2026-06-01T00:00:00Z', '2026-06-30T23:59:59Z');
    expect(result.error).toBeUndefined();
    expect(result.data?.map((item) => item.mediaPreview?.url)).toEqual([
      'https://signed.example.com/uploads/square.jpg', 'https://signed.example.com/derived/story.jpg',
    ]);
    const assetQuery = supabaseMock.calls.findIndex((call) => call.method === 'from' && call.args[0] === 'media_assets');
    expect(assetQuery).toBeGreaterThanOrEqual(0);
    expect(supabaseMock.calls.slice(assetQuery)).toContainEqual({ method: 'eq', args: ['account_id', 'acc-1'] });
  });

  it.each(['missing asset', 'missing derivative', 'failed story signing', 'failed asset lookup', 'failed signing'])(
    'handles %s without claiming the wrong story preview', async (scenario) => {
      supabaseMock.mock.order = vi.fn().mockResolvedValue({ data: [{
        id: 'story', platform: 'instagram', placement: 'story', status: 'scheduled',
        scheduled_for: '2026-06-15T06:00:00Z',
        content_media_attachments: [{ media_id: 'media-1', position: 0,
          media_library: { file_url: 'uploads/original.jpg', file_type: 'image/jpeg' } }],
      }], error: null });
      supabaseMock.enqueueResult({
        data: scenario === 'missing asset' ? [] : [{ id: 'media-1', storage_path: 'uploads/original.jpg',
          media_type: 'image', derived_variants: scenario === 'missing derivative' ? {} : { story: 'derived/story.jpg' } }],
        error: scenario === 'failed asset lookup' ? { message: 'Asset lookup failed' } : null,
      });
      const createSignedUrls = vi.fn(async (paths: string[]) => ({
        data: paths.map((path) => ({ path,
          signedUrl: `https://signed.example.com/${path}`,
          error: path === 'derived/story.jpg' ? 'Not found' : null,
        })),
        error: scenario === 'failed signing' ? { message: 'Signing failed' } : null,
      }));
      supabaseMock.mock.storage = { from: vi.fn(() => ({ createSignedUrls })) };
      const { getCalendarItemsAction } = await import('@/app/actions/content');
      const result = await getCalendarItemsAction('2026-06-01T00:00:00Z', '2026-06-30T23:59:59Z');
      if (scenario === 'failed asset lookup') {
        expect(result.error).toBe('We could not load your scheduled posts. Please refresh the page to try again.');
        expect(createSignedUrls).not.toHaveBeenCalled();
      } else {
        expect(result.error).toBeUndefined();
        expect(result.data?.[0].mediaPreview).toEqual(scenario === 'failed signing' ? null : {
          url: 'https://signed.example.com/uploads/original.jpg', mediaType: 'image',
        });
      }
    },
  );

  it('returns signed media preview URLs instead of raw storage paths', async () => {
    (supabaseMock.mock as Record<string, unknown>).order = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'order', args });
      return Promise.resolve({
        data: [
          {
            id: 'ci-1',
            platform: 'facebook',
            status: 'scheduled',
            placement: 'feed',
            campaign_name: 'Quiz Night',
            scheduled_for: '2026-06-15T10:00:00.000Z',
            scheduled_at: '2026-06-15T10:00:00.000Z',
            content_media_attachments: [
              {
                media_id: 'media-1',
                position: 0,
                media_library: {
                  id: 'media-1',
                  file_url: 'media/uploads/photo.jpg',
                  file_type: 'image/jpeg',
                },
              },
            ],
          },
        ],
        error: null,
      });
    });

    (supabaseMock.mock as Record<string, unknown>).storage = {
      from: vi.fn(() => ({
        createSignedUrls: vi.fn().mockResolvedValue({
          data: [
            {
              path: 'uploads/photo.jpg',
              signedUrl: 'https://signed.example.com/photo.jpg?token=abc',
              error: null,
            },
          ],
          error: null,
        }),
      })),
    };

    const { getCalendarItemsAction } = await import('@/app/actions/content');
    const result = await getCalendarItemsAction(
      '2026-06-01T00:00:00.000Z',
      '2026-06-30T23:59:59.999Z',
    );

    expect(result.data?.[0]?.mediaPreview).toEqual({
      url: 'https://signed.example.com/photo.jpg?token=abc',
      mediaType: 'image',
    });
  });
});

// ---------------------------------------------------------------------------
// getDraft — account scoping (B2)
// ---------------------------------------------------------------------------

describe('getDraft', () => {
  let supabaseMock: ReturnType<typeof createChainMock>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();

    supabaseMock = createChainMock();
    supabaseMock.enqueueResult({
      data: {
        id: 'ci-1',
        account_id: 'acc-1',
        content_type: 'event',
        status: 'draft',
        title: 'Test',
        body_draft: null,
        campaign_name: null,
        scheduled_at: null,
        event_date: null,
        event_end_date: null,
        coupon_code: null,
        recurring_day_of_week: null,
        auto_confirm: false,
        ai_generation_params: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
      error: null,
    });

    vi.mocked(requireAuthContext).mockResolvedValue({
      supabase: supabaseMock.mock as never,
      accountId: 'acc-1',
      activeAccountId: 'acc-1',
      brands: [{ accountId: 'acc-1', name: 'Test', timezone: 'Europe/London', features: { paidAds: false, tournaments: false, managementImport: false, googlePosts: false, linkedin: false, pinterest: false }, role: 'owner', joinedAt: null }],
      isSuperAdmin: false,
    features: { paidAds: false, tournaments: false, managementImport: false, googlePosts: false, linkedin: false, pinterest: false },
    role: 'owner',
      user: { id: 'user-1', email: 'test@test.com', accountId: 'acc-1', activeAccountId: 'acc-1', businessName: 'Test', timezone: 'Europe/London', brands: [{ accountId: 'acc-1', name: 'Test', timezone: 'Europe/London', features: { paidAds: false, tournaments: false, managementImport: false, googlePosts: false, linkedin: false, pinterest: false }, role: 'owner', joinedAt: null }], isSuperAdmin: false } as never,
    });
  });

  it('includes account_id filter in query', async () => {
    const { getDraft } = await import('@/app/actions/content');
    await getDraft('ci-1');

    expect(supabaseMock.hasEqCall('account_id', 'acc-1')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// listDrafts — account scoping (B2)
// ---------------------------------------------------------------------------

describe('listDrafts', () => {
  let supabaseMock: ReturnType<typeof createChainMock>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();

    supabaseMock = createChainMock();

    // Override order + limit to return terminal result for list query
    (supabaseMock.mock as Record<string, unknown>).order = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'order', args });
      return supabaseMock.mock;
    });
    (supabaseMock.mock as Record<string, unknown>).limit = vi.fn((...args: unknown[]) => {
      supabaseMock.calls.push({ method: 'limit', args });
      return Promise.resolve({ data: [], error: null });
    });

    vi.mocked(requireAuthContext).mockResolvedValue({
      supabase: supabaseMock.mock as never,
      accountId: 'acc-1',
      activeAccountId: 'acc-1',
      brands: [{ accountId: 'acc-1', name: 'Test', timezone: 'Europe/London', features: { paidAds: false, tournaments: false, managementImport: false, googlePosts: false, linkedin: false, pinterest: false }, role: 'owner', joinedAt: null }],
      isSuperAdmin: false,
    features: { paidAds: false, tournaments: false, managementImport: false, googlePosts: false, linkedin: false, pinterest: false },
    role: 'owner',
      user: { id: 'user-1', email: 'test@test.com', accountId: 'acc-1', activeAccountId: 'acc-1', businessName: 'Test', timezone: 'Europe/London', brands: [{ accountId: 'acc-1', name: 'Test', timezone: 'Europe/London', features: { paidAds: false, tournaments: false, managementImport: false, googlePosts: false, linkedin: false, pinterest: false }, role: 'owner', joinedAt: null }], isSuperAdmin: false } as never,
    });
  });

  it('includes account_id filter in query', async () => {
    const { listDrafts } = await import('@/app/actions/content');
    await listDrafts();

    expect(supabaseMock.hasEqCall('account_id', 'acc-1')).toBe(true);
  });
});
