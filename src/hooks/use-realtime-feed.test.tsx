// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FeedEvent } from '@/types/notifications';

const {
  mockChannel,
  mockOn,
  mockRemoveChannel,
  mockSubscribe,
} = vi.hoisted(() => {
  const mockSubscribe = vi.fn();
  const channel = {
    on: vi.fn(() => channel),
    subscribe: mockSubscribe,
  };
  return {
    mockChannel: vi.fn(() => channel),
    mockOn: channel.on,
    mockRemoveChannel: vi.fn(() => Promise.resolve('ok')),
    mockSubscribe,
  };
});

vi.mock('@/lib/supabase/client', () => ({
  createBrowserSupabaseClient: vi.fn(() => ({
    channel: mockChannel,
    removeChannel: mockRemoveChannel,
  })),
}));

import { useRealtimeFeed } from './use-realtime-feed';

describe('realtime feed hooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSubscribe.mockReturnValue({
      on: mockOn,
      subscribe: mockSubscribe,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('keeps initial activity events when websocket subscription is unavailable', () => {
    mockSubscribe.mockImplementationOnce(() => {
      throw new Error('WebSocket not available');
    });
    const initialEvents: FeedEvent[] = [{
      id: 'evt-1',
      type: 'publish_failure',
      platform: 'facebook',
      message: 'Failed',
      timestamp: '2026-05-21T12:00:00.000Z',
      category: 'publish_failed',
      metadata: null,
      resourceId: null,
      readAt: null,
    }];

    const { result } = renderHook(() => useRealtimeFeed('acc-1', initialEvents));

    expect(result.current.events).toEqual(initialEvents);
    expect(mockChannel).toHaveBeenCalledWith('activity-feed:acc-1');
  });

  const event = (id: string): FeedEvent => ({
    id,
    type: 'publish_failure',
    platform: null,
    message: id,
    timestamp: '2026-05-21T12:00:00.000Z',
    category: 'publish_failed',
    metadata: null,
    resourceId: null,
    readAt: null,
  });

  it('listens to the notifications table only', () => {
    renderHook(() => useRealtimeFeed('acc-1', []));

    const tables = mockOn.mock.calls.map((call) => (call as unknown as [string, { table: string }])[1].table);
    expect(new Set(tables)).toEqual(new Set(['notifications']));
  });

  it('takes an item off at once, and follows a fresh list from the server', () => {
    const { result, rerender } = renderHook(({ initial }) => useRealtimeFeed('acc-1', initial), {
      initialProps: { initial: [event('a'), event('b')] },
    });

    act(() => result.current.remove('a'));
    expect(result.current.events.map((item) => item.id)).toEqual(['b']);

    rerender({ initial: [event('c')] });
    expect(result.current.events.map((item) => item.id)).toEqual(['c']);
  });
});
