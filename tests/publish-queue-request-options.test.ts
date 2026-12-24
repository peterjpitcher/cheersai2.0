import { describe, expect, it } from 'vitest';

import { readPublishQueueRequest } from '../supabase/functions/publish-queue/request-options';

/**
 * publish-queue takes no lead window: a caller holding only the public anon key
 * (which passes verify_jwt) must not be able to have scheduled posts published
 * early. The only thing read from the body is a label.
 */
describe('readPublishQueueRequest', () => {
  it('ignores any lead window a caller sends', () => {
    for (const requested of [525600, 5, -60, '100000', null, 0]) {
      expect(readPublishQueueRequest({ leadWindowMinutes: requested, source: 'x' }), String(requested)).toEqual({
        source: 'x',
      });
    }
  });

  it('falls back to an "unknown" source for an empty or malformed body', () => {
    for (const payload of [undefined, null, 'text', 42, [], {}]) {
      expect(readPublishQueueRequest(payload), JSON.stringify(payload)).toEqual({ source: 'unknown' });
    }
  });

  it('keeps the source label short and trimmed', () => {
    expect(readPublishQueueRequest({ source: '  tournament  ' }).source).toBe('tournament');
    expect(readPublishQueueRequest({ source: 'x'.repeat(500) }).source).toHaveLength(64);
    expect(readPublishQueueRequest({ source: 123 }).source).toBe('unknown');
  });
});
