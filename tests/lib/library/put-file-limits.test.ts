import { afterEach, describe, expect, it, vi } from 'vitest';

import { putFile, STALL_MS } from '@/lib/library/put-file';

class FakeRequest {
  static latest: FakeRequest;
  upload: { onprogress?: (event: { lengthComputable: boolean; loaded: number; total: number }) => void } = {};
  status = 0;
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  ontimeout?: () => void;
  constructor() {
    FakeRequest.latest = this;
  }
  open() {}
  send() {}
  abort() {
    this.onabort?.();
  }
}

function send() {
  vi.useFakeTimers();
  vi.stubGlobal('XMLHttpRequest', FakeRequest);
  const outcome = vi.fn();
  void putFile('https://example.test/put', new Blob(['x']), 'image/jpeg', () => undefined).then(
    () => outcome('sent'),
    () => outcome('failed'),
  );
  return { outcome, request: FakeRequest.latest };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a send that stalls', () => {
  it('fails once nothing has moved for the limit', async () => {
    const { outcome } = send();
    await vi.advanceTimersByTimeAsync(STALL_MS + 1);
    expect(outcome).toHaveBeenCalledWith('failed');
  });

  it('carries on while it is still moving, however long it takes', async () => {
    const { outcome, request } = send();
    for (let sent = 1; sent <= 4; sent += 1) {
      await vi.advanceTimersByTimeAsync(STALL_MS - 1000);
      request.upload.onprogress!({ lengthComputable: true, loaded: sent, total: 5 });
    }
    expect(outcome).not.toHaveBeenCalled();
    request.status = 200;
    request.onload!();
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).toHaveBeenCalledWith('sent');
  });

  it.each(['onabort', 'ontimeout'] as const)('fails on %s', async (event) => {
    const { outcome, request } = send();
    request[event]?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).toHaveBeenCalledWith('failed');
  });

  it('gives a size sent without progress a time limit too', async () => {
    const fetchSpy = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    await putFile('https://example.test/put', new Blob(['x']), 'image/jpeg');
    expect(fetchSpy.mock.calls[0]).toMatchObject([expect.any(String), { signal: expect.any(AbortSignal) }]);
  });
});
