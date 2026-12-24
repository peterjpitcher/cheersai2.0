import { afterEach, describe, expect, it, vi } from 'vitest';

import { META_TIMEOUT_MS, MetaTimeoutError, metaFetch } from '@/lib/meta/graph-client';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('metaFetch', () => {
  it('retries a read after a server error', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValueOnce(reply(500, {})).mockResolvedValueOnce(reply(200, { id: '1' }));
    vi.stubGlobal('fetch', fetchMock);

    const pending = metaFetch('https://graph.example/x', { method: 'GET' });
    await vi.runAllTimersAsync();

    await expect(pending).resolves.toMatchObject({ json: { id: '1' } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never sends a write twice', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply(500, {}));
    vi.stubGlobal('fetch', fetchMock);

    await metaFetch('https://graph.example/x', { method: 'POST' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives a call a time limit and reports running out of it', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Object.assign(new Error('aborted'), { name: 'TimeoutError' })));

    await expect(metaFetch('https://graph.example/x', { method: 'POST' })).rejects.toBeInstanceOf(MetaTimeoutError);
    expect(timeout).toHaveBeenCalledWith(META_TIMEOUT_MS);
  });
});
