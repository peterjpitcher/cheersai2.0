import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { maxDuration } from '@/app/api/cron/publish-scheduler/route';
import {
  CLAIM_WINDOW_MS, RUN_CEILING_MS, STUCK_AFTER_MINUTES, WORST_JOB_MS,
} from '../supabase/functions/publish-queue/limits';

const ROOT = join(__dirname, '../supabase/functions/publish-queue');

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
  });

afterEach(() => vi.unstubAllGlobals());

describe("the sender's time limits", () => {
  it('leave a job claimed at the last moment time to finish, inside every outer limit', () => {
    expect(CLAIM_WINDOW_MS + WORST_JOB_MS).toBeLessThan(RUN_CEILING_MS);
    expect(RUN_CEILING_MS).toBeLessThan(maxDuration * 1000);
    expect(RUN_CEILING_MS).toBeLessThan(STUCK_AFTER_MINUTES * 60_000);
  });

  it('no call is made without a time-out', () => {
    const bare = sources(ROOT)
      .filter((path) => !path.endsWith('limits.ts'))
      .flatMap((path) =>
        readFileSync(path, 'utf8')
          .split('\n')
          .filter((line) => /(^|[^\w.])fetch\(/.test(line) && !/signal:/.test(line))
          .map((line) => `${path.slice(ROOT.length + 1)}: ${line.trim()}`),
      );

    expect(bare).toEqual([]);
  });
});
