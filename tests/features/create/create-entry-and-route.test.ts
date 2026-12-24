import { DateTime } from 'luxon';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { regenerateWithModifier } from '@/features/create/generate-client';
import { noTimeLeftOn, slotForDate } from '@/features/create/initial-date';
import { normaliseBannerText } from '@/lib/banner/text';

const user = vi.hoisted(() => vi.fn());
const write = vi.hoisted(() => vi.fn(async () => ({ data: { copy: {}, warnings: [] } })));
vi.mock('@/lib/auth/server', () => ({ getCurrentUser: user }));
vi.mock('@/app/actions/ai-generate', () => ({ generateContent: write, regenerateWithModifier: write }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const now = DateTime.fromISO('2026-05-20T15:20:00', { zone: 'Europe/London' });

describe('the date the wizard was opened for', () => {
  it('picks the usual time on a later day', () => {
    expect(slotForDate('2026-05-25', 'event', now)).toMatchObject({ date: '2026-05-25', source: 'manual' });
  });

  it('opens on tomorrow when today has no time left, and says so', () => {
    const late = DateTime.fromISO('2026-05-20T23:20:00', { zone: 'Europe/London' });

    expect(noTimeLeftOn('2026-05-20', 'instant_post', late)).toBe(true);
    expect(slotForDate('2026-05-20', 'instant_post', late)).toMatchObject({ date: '2026-05-21' });
    expect(noTimeLeftOn('2026-05-20', 'instant_post', now)).toBe(false);
  });

  it('picks a time still ahead on the same day, and nothing for a day that has gone', () => {
    const today = slotForDate('2026-05-20', 'story', now);
    expect(today === null || today.time > '15:20').toBe(true);
    expect(slotForDate('2026-05-19', 'event', now)).toBeNull();
    expect(slotForDate('not-a-date', 'event', now)).toBeNull();
  });
});

describe('overlay text typed on a phone', () => {
  it('turns curly quotes into straight ones', () => {
    expect(normaliseBannerText('JO\u2019S \u201CQUIZ\u201D')).toEqual(normaliseBannerText('JO\'S "QUIZ"'));
  });
});

describe('POST /api/create/generate', () => {
  const post = async (body: unknown, headers: Record<string, string> = {}) => {
    const { NextRequest } = await import('next/server');
    const { POST } = await import('@/app/api/create/generate/route');
    return POST(new NextRequest('https://app.test/api/create/generate', { method: 'POST', headers, body: JSON.stringify(body) }));
  };

  it('answers a signed-out call with a message, and writes nothing', async () => {
    user.mockResolvedValue(null);

    const response = await post({ contentId: 'c', brief: {} });

    expect(response.status).toBe(401);
    expect((await response.json()).error).toContain('signed out');
    expect(write).not.toHaveBeenCalled();
  });

  it('refuses another site', async () => {
    user.mockResolvedValue({ activeAccountId: 'a' });

    expect((await post({ contentId: 'c', brief: {} }, { origin: 'https://elsewhere.test' })).status).toBe(403);
    expect(write).not.toHaveBeenCalled();
  });

  it("hands the request's own signal to the writing", async () => {
    user.mockResolvedValue({ activeAccountId: 'a' });

    await post({ contentId: 'c', brief: {}, context: { signal: 'not a signal' } });

    expect((write.mock.calls[0] as unknown[])[2]).toMatchObject({ signal: expect.any(AbortSignal) });
  });

  it('writes for a signed-in owner', async () => {
    user.mockResolvedValue({ activeAccountId: 'a' });

    expect((await post({ contentId: 'c', brief: { title: 'x' } })).status).toBe(200);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('gives an error, not a rejection, when the request cannot be made', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));

    await expect(regenerateWithModifier('c', {} as never, 'shorter')).resolves.toEqual({ error: expect.any(String) });
  });
});
