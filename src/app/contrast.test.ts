import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/app/globals.css'), 'utf8');

const tokens = (block: string): Record<string, string> =>
  Object.fromEntries(Array.from(block.matchAll(/(--[\w-]+):\s*(#[0-9A-Fa-f]{6});/g), (m) => [m[1], m[2]]));

const base = tokens(css.slice(css.indexOf(':root {'), css.indexOf('body:has([data-touch])')));
const start = css.indexOf('body:has([data-touch])');
const app = { ...base, ...tokens(css.slice(start, css.indexOf('}', start))) };

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const surfaces = ['--c-card', '--c-paper', '--c-paper-2', '--c-orange-soft', '--c-orange-tint'];
const texts = ['--c-ink', '--c-ink-2', '--c-ink-3', '--c-ink-4', '--c-orange', '--c-orange-hi', '--c-orange-lo'];

describe('text contrast in the signed-in app', () => {
  it.each(texts.flatMap((text) => surfaces.map((surface) => [text, surface])))('%s on %s', (text, surface) => {
    expect(ratio(app[text], app[surface])).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['--c-orange', '--c-orange-hi', '--c-claret', '--c-status-posted-fg', '--c-ink'])('white on %s', (fill) => {
    expect(ratio('#FFFFFF', app[fill])).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['posted', 'publishing', 'scheduled', 'draft', 'failed'])('the %s status chip', (status) => {
    expect(ratio(app[`--c-status-${status}-fg`], app[`--c-status-${status}-bg`])).toBeGreaterThanOrEqual(4.5);
  });
});
