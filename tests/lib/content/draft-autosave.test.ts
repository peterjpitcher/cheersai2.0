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

    expect(saveDraft).toHaveBeenCalledWith('draft-1', state);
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
