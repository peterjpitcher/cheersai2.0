import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { PUBLISH_QUEUE_VERSION } from '../supabase/functions/publish-queue/version';

const FUNCTIONS = path.resolve(__dirname, '../supabase/functions');

function sourceHash(): string {
  const files = ['publish-queue', '_shared']
    .flatMap((folder) =>
      readdirSync(path.join(FUNCTIONS, folder), { recursive: true, encoding: 'utf8' }).map((file) =>
        path.posix.join(folder, file.split(path.sep).join('/')),
      ),
    )
    .filter((file) => file.endsWith('.ts') && file !== 'publish-queue/version.ts')
    .sort();
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(`${file}\n${readFileSync(path.join(FUNCTIONS, file), 'utf8').replace(/\r\n/g, '\n')}\n`);
  }
  return hash.digest('hex').slice(0, 12);
}

describe('publish-queue version', () => {
  it('matches the function source, so a deployed copy that is behind can be told apart', () => {
    const current = sourceHash();
    expect(
      PUBLISH_QUEUE_VERSION,
      `The function source changed. Set PUBLISH_QUEUE_VERSION in supabase/functions/publish-queue/version.ts to "${current}".`,
    ).toBe(current);
  });
});
