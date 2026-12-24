import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mustCount, mustRead, mustReadAll, ReadError } from '@/lib/supabase/read';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const failed = Promise.resolve({ data: null, count: null, error: { message: 'connection reset', code: '57P01' } });

describe('reads that fail loudly', () => {
  it('answers the rows, or nothing for a row that is not there', async () => {
    await expect(mustRead(Promise.resolve({ data: [1], error: null }), 'x')).resolves.toEqual([1]);
    await expect(mustRead(Promise.resolve({ data: null, error: null }), 'x')).resolves.toBeNull();
  });

  it('throws and logs a failed read, never an empty answer', async () => {
    await expect(mustRead(failed, 'the post list')).rejects.toBeInstanceOf(ReadError);
    await expect(mustCount(failed, 'the count')).rejects.toBeInstanceOf(ReadError);
    await expect(mustReadAll(() => failed, 'the list')).rejects.toBeInstanceOf(ReadError);
    expect(console.error).toHaveBeenCalled();
  });
});
