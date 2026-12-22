// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { generateImageDerivatives } from '@/lib/library/client-derivatives';
import { uploadPinVariant } from '@/lib/library/upload-pin-variant';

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

describe('image sizes', () => {
  it('are the three standard ones unless the brand has Pinterest', async () => {
    const { blobs } = await generateImageDerivatives(file);

    expect(Object.keys(blobs)).toEqual(['square', 'story', 'landscape']);
    expect(drawn).toEqual(STANDARD);
  });

  it('include the 2:3 pin for a brand with Pinterest', async () => {
    const { blobs } = await generateImageDerivatives(file, { pinterest: true });

    expect(Object.keys(blobs)).toEqual(['square', 'story', 'landscape', 'pin']);
    expect(drawn).toEqual([...STANDARD, [1000, 1500]]);
  });

  it('keep the other three when the pin cannot be made', async () => {
    failWidth = 1000;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const { blobs } = await generateImageDerivatives(file, { pinterest: true });

    expect(Object.keys(blobs)).toEqual(['square', 'story', 'landscape']);
  });
});

describe('uploading the pin size', () => {
  const target = { uploadUrl: 'https://upload.test/pin', contentType: 'image/jpeg' };

  it.each([
    ['succeeds', async () => ({ ok: true }), true],
    ['is refused', async () => ({ ok: false, status: 500 }), false],
    ['cannot reach storage', async () => Promise.reject(new Error('offline')), false],
  ])('never throws when it %s', async (_label, respond, expected) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn(respond));

    await expect(uploadPinVariant(target, new Blob(['x']))).resolves.toBe(expected);
  });
});
