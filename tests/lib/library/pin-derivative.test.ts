// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { generateImageDerivatives } from '@/lib/library/client-derivatives';

/** The 2:3 size is made only when asked for, and never costs the other sizes. */

let drawn: Array<[number, number]> = [];
let failWidth = 0;

beforeEach(() => {
  drawn = [];
  failWidth = 0;
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => undefined;
  vi.stubGlobal(
    'Image',
    class {
      width = 1080;
      height = 1080;
      naturalWidth = 1080;
      naturalHeight = 1080;
      onload: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => ({ clearRect: () => undefined, drawImage: () => undefined, fillRect: () => undefined }) as never,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done) {
    drawn.push([this.width, this.height]);
    done(this.width === failWidth ? null : new Blob(['x']));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const file = new File(['x'], 'menu.jpg', { type: 'image/jpeg' });
const STANDARD: Array<[number, number]> = [
  [1080, 1350],
  [1080, 1920],
  [1920, 1080],
];

/** The small picture for grids and tiles keeps the picture's own shape. */
const THUMB: [number, number] = [480, 480];

describe('image sizes', () => {
  it('are the three standard ones unless the brand has Pinterest', async () => {
    const { blobs } = await generateImageDerivatives(file);

    expect(Object.keys(blobs)).toEqual(['square', 'story', 'landscape', 'thumb']);
    expect(drawn).toEqual([...STANDARD, THUMB]);
  });

  it('include the 2:3 pin for a brand with Pinterest', async () => {
    const { blobs } = await generateImageDerivatives(file, { pinterest: true });

    expect(Object.keys(blobs)).toEqual(['square', 'story', 'landscape', 'pin', 'thumb']);
    expect(drawn).toEqual([...STANDARD, [1000, 1500], THUMB]);
  });

  it('keep the other three when the pin cannot be made', async () => {
    failWidth = 1000;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const { blobs } = await generateImageDerivatives(file, { pinterest: true });

    expect(Object.keys(blobs)).toEqual(['square', 'story', 'landscape', 'thumb']);
  });
});
