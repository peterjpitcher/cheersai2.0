import { afterEach, describe, expect, it, vi } from 'vitest';

import { tournamentDebug, tournamentDebugError } from '@/lib/tournament/debug';

afterEach(() => vi.restoreAllMocks());

describe('tournament logging', () => {
  it('records an error outside development, and keeps the trace quiet', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    tournamentDebugError('generation failed', new Error('no image'), { fixture: 'abc' });
    tournamentDebug('step', {});

    expect(error.mock.calls.flat().map(String).join(' ')).toContain('generation failed');
    expect(info).not.toHaveBeenCalled();
  });
});
