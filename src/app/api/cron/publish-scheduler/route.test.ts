/**
 * Tests for the publish-scheduler cron route.
 * Covers auth, the every-minute invocation and every way a run can fail.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';

// --- Mocks ---

vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: vi.fn(),
}));

const warn = vi.hoisted(() => vi.fn());
const recordPublishQueueVersion = vi.hoisted(() => vi.fn());

vi.mock('@/lib/notifications/publish-queue-watch', () => ({ recordPublishQueueVersion }));

vi.mock('@/lib/logging', () => ({
  createLogger: vi.fn(() => ({
    info: vi.fn(),
    error: vi.fn(),
    warn,
    debug: vi.fn(),
  })),
}));

import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { PUBLISH_QUEUE_VERSION } from '../../../../../supabase/functions/publish-queue/version';
import { GET, maxDuration, POST } from './route';

// --- Helpers ---

beforeAll(() => {
  process.env.CRON_SECRET = 'test-secret';
});

beforeEach(() => {
  vi.clearAllMocks();
});

function makeRequest(headers: Record<string, string> = {}, method = 'GET'): Request {
  return new Request('http://localhost/api/cron/publish-scheduler', {
    method,
    headers: new Headers(headers),
  });
}

function setupDb() {
  const mockFunctionsInvoke = vi.fn().mockResolvedValue({
    data: { ok: true, processed: 0 },
    error: null,
  });
  const mockDb = { functions: { invoke: mockFunctionsInvoke }, mockFunctionsInvoke };
  vi.mocked(createServiceSupabaseClient).mockReturnValue(mockDb as never);
  return mockDb;
}

// --- Tests ---

describe('publish-scheduler cron route', () => {
  describe('authentication', () => {
    it('should return 401 when no secret is provided', async () => {
      const res = await GET(makeRequest());
      expect(res.status).toBe(401);
    });

    it('should return 401 when wrong secret is provided', async () => {
      const res = await GET(makeRequest({ 'x-cron-secret': 'wrong-secret' }));
      expect(res.status).toBe(401);
    });

    it('should accept x-cron-secret header', async () => {
      setupDb();
      const res = await GET(makeRequest({ 'x-cron-secret': 'test-secret' }));
      expect(res.status).toBe(200);
    });

    it('should accept Authorization Bearer header', async () => {
      setupDb();
      const res = await GET(makeRequest({ Authorization: 'Bearer test-secret' }));
      expect(res.status).toBe(200);
    });
  });

  describe('a clean run', () => {
    it('returns what the publish-queue function answered', async () => {
      const mockDb = setupDb();

      const res = await GET(makeRequest({ 'x-cron-secret': 'test-secret' }));

      expect(await res.json()).toEqual({ legacyBridge: true, ok: true, processed: 0 });
      expect(mockDb.mockFunctionsInvoke).toHaveBeenCalledWith('publish-queue', {
        body: { source: 'vercel-publish-scheduler' },
      });
    });
  });

  describe('publish-queue bridge failures', () => {
    async function runBridge(answer: { data: unknown; error: unknown }) {
      const mockDb = setupDb();
      mockDb.mockFunctionsInvoke.mockResolvedValueOnce(answer);
      return GET(makeRequest({ 'x-cron-secret': 'test-secret' }));
    }

    it.each([
      ['the call fails or answers non-2xx', { data: null, error: { message: 'Edge Function returned a non-2xx status code' } }],
      ['the function answers 2xx with an error', { data: { ok: true, processed: 0, error: { message: 'query failed' } }, error: null }],
      ['the function reports a step that failed', { data: { ok: false, processed: 1, warnings: ['x'] }, error: null }],
      ['the answer is not the expected shape', { data: 'gateway page', error: null }],
    ])('returns 500 when %s', async (_name, answer) => {
      expect((await runBridge(answer)).status).toBe(500);
    });

    it('warns when the function reports another version, or none, and not when it matches', async () => {
      for (const version of [undefined, 'something-else']) {
        warn.mockClear();
        expect((await runBridge({ data: { ok: true, processed: 0, version }, error: null })).status).toBe(200);
        expect(warn).toHaveBeenCalledWith(
          'publish-queue is not running the version this app expects',
          { running: version ?? 'not reported', expected: PUBLISH_QUEUE_VERSION },
        );
      }
      warn.mockClear();
      await runBridge({ data: { ok: true, processed: 0, version: PUBLISH_QUEUE_VERSION }, error: null });
      expect(warn).not.toHaveBeenCalled();
    });

    it('records the version that answered, and a failure to record does not fail the run', async () => {
      recordPublishQueueVersion.mockRejectedValueOnce(new Error('write failed'));

      expect((await runBridge({ data: { ok: true, processed: 0, version: 'abc' }, error: null })).status).toBe(200);
      expect(recordPublishQueueVersion).toHaveBeenCalledWith(expect.anything(), 'abc', PUBLISH_QUEUE_VERSION);
    });

    it('allows longer than the function gateway before timing out', () => {
      expect(maxDuration).toBeGreaterThan(150);
    });
  });

  describe('the every-minute invocation', () => {
    it('invokes publish-queue exactly once, for GET and for POST', async () => {
      for (const [handler, method] of [[GET, 'GET'], [POST, 'POST']] as const) {
        const mockDb = setupDb();
        const res = await handler(makeRequest({ Authorization: 'Bearer test-secret' }, method));

        expect(res.status).toBe(200);
        expect(mockDb.mockFunctionsInvoke.mock.calls).toEqual([
          ['publish-queue', { body: { source: 'vercel-publish-scheduler' } }],
        ]);
      }
    });

    it('does not build a client or invoke anything for an unauthorised caller', async () => {
      const mockDb = setupDb();
      for (const handler of [GET, POST]) {
        expect((await handler(makeRequest({ 'x-cron-secret': 'wrong-secret' }))).status).toBe(401);
      }
      expect(createServiceSupabaseClient).not.toHaveBeenCalled();
      expect(mockDb.mockFunctionsInvoke).not.toHaveBeenCalled();
    });

    it('lets a thrown invocation fail the run', async () => {
      const mockDb = setupDb();
      mockDb.mockFunctionsInvoke.mockRejectedValueOnce(new Error('network down'));

      await expect(GET(makeRequest({ 'x-cron-secret': 'test-secret' }))).rejects.toThrow('network down');
    });

    it('answers 500 when the database cannot be reached', async () => {
      const mockDb = setupDb();
      mockDb.mockFunctionsInvoke.mockResolvedValueOnce({ data: null, error: { message: 'fetch failed' } });

      expect((await GET(makeRequest({ 'x-cron-secret': 'test-secret' }))).status).toBe(500);
    });
  });
});
