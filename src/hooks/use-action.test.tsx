// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const toastError = vi.fn();
const report = vi.fn();
vi.mock('@/components/providers/toast-provider', () => ({
  appToast: { error: (...a: unknown[]) => toastError(...a) },
}));
vi.mock('@/lib/sentry/browser', () => ({ reportBrowserError: (...a: unknown[]) => report(...a) }));

const { useAction, UNCONFIRMED_MESSAGE } = await import('@/hooks/use-action');

beforeEach(() => vi.clearAllMocks());

describe('useAction', () => {
  it('clears the busy state, shows a toast and reports when the call throws', async () => {
    const { result } = renderHook(() => useAction());
    let answer: unknown = 'unset';
    await act(async () => {
      answer = await result.current.run(async () => {
        throw new Error('network down');
      });
    });
    expect(answer).toBeUndefined();
    expect(result.current.pending).toBe(false);
    expect(toastError).toHaveBeenCalledWith(UNCONFIRMED_MESSAGE);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('hands back the result, a returned error included, without a toast', async () => {
    const { result } = renderHook(() => useAction());
    let answer: unknown;
    await act(async () => {
      answer = await result.current.run(async () => ({ error: 'No' }));
    });
    expect(answer).toEqual({ error: 'No' });
    expect(toastError).not.toHaveBeenCalled();
  });
});
