import { describe, expect, it } from 'vitest';

import { PINTEREST_PIN_SIZE, pinterestCropRect } from '@/lib/library/pinterest-derivative';

describe('pinterestCropRect', () => {
  it('is 1000 x 1500', () => {
    expect(PINTEREST_PIN_SIZE).toEqual({ width: 1000, height: 1500 });
  });

  it.each([
    ['a wide image', 3000, 1500, { x: 1000, y: 0, width: 1000, height: 1500 }],
    ['a tall image', 1000, 2000, { x: 0, y: 250, width: 1000, height: 1500 }],
    ['a 2:3 image', 800, 1200, { x: 0, y: 0, width: 800, height: 1200 }],
    ['a square', 900, 900, { x: 150, y: 0, width: 600, height: 900 }],
  ])('crops the centre of %s', (_name, width, height, expected) => {
    expect(pinterestCropRect(width, height)).toEqual(expected);
  });

  it.each([
    [0, 10],
    [10, -1],
    [Number.NaN, 10],
    [Number.POSITIVE_INFINITY, 10],
  ])('refuses %d x %d', (width, height) => {
    expect(() => pinterestCropRect(width, height)).toThrow();
  });
});
