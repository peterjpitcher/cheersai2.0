// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const saveDraft = vi.hoisted(() => vi.fn());
vi.mock('@/app/actions/content', () => ({ saveDraft }));

import { useAutoSaveDraft } from '@/lib/content/draft-autosave';

const state = { step: 1, contentType: 'event' as const, brief: {} };

beforeEach(() => {
  vi.clearAllMocks();
  saveDraft.mockResolvedValue({ success: true });
});

describe('useAutoSaveDraft', () => {
  it('makes the first save with the id just created, before it has rendered', async () => {
    const { result } = renderHook(() => useAutoSaveDraft(null));

    await act(() => result.current.save(state, 'draft-1'));

    expect(saveDraft).toHaveBeenCalledWith('draft-1', state, null);
  });

  it('reports a failed save and sends the same state again next time', async () => {
    saveDraft.mockResolvedValueOnce({ error: 'We could not save your draft. Please try again.' });
    const { result } = renderHook(() => useAutoSaveDraft('draft-1'));

    await act(() => result.current.save(state));
    expect(result.current.lastError).toBe('We could not save your draft. Please try again.');

    await act(() => result.current.save(state));
    expect(saveDraft).toHaveBeenCalledTimes(2);
    expect(result.current.lastError).toBeNull();
  });
});

describe('useAutoSaveDraft and another tab', () => {
  it('saves against the revision it last saw, and stops once the draft has moved on', async () => {
    saveDraft.mockResolvedValueOnce({ success: true, revision: 'r2' });
    saveDraft.mockResolvedValueOnce({ error: 'changed', conflict: true });
    const { result } = renderHook(() => useAutoSaveDraft('draft-1'));
    act(() => result.current.adopt(state, 'r1'));

    await act(() => result.current.save(state)); // what is already stored
    expect(saveDraft).not.toHaveBeenCalled();

    await act(() => result.current.save({ ...state, step: 2 }));
    await act(() => result.current.save({ ...state, step: 3 }));
    await act(() => result.current.save({ ...state, step: 0 }));

    expect(saveDraft.mock.calls.map((call) => call[2])).toEqual(['r1', 'r2']);
    expect(result.current.conflict).toBe(true);
  });
});
