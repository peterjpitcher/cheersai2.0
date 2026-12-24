import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/** Every screen names itself, so browser tabs and screen readers can tell them apart. */
function pages(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return pages(path);
    return entry.name === 'page.tsx' ? [path] : [];
  });
}

const screens = pages(join(process.cwd(), 'src/app/(app)')).filter((path) => {
  // Tournament screens are looked after separately; a redirect shows nothing.
  if (path.includes('tournaments')) return false;
  return /return\s*\(?\s*</.test(readFileSync(path, 'utf8'));
});

describe('page titles', () => {
  it.each(screens.map((path) => [path.split('src/app/')[1], path]))('%s has its own', (_name, path) => {
    expect(readFileSync(path as string, 'utf8')).toMatch(/export const metadata[\s\S]*?title:|generateMetadata/);
  });
});
