/**
 * The image size Pinterest recommends: 2:3, 1000 x 1500. Pure and browser-safe,
 * for the derivative step in ./client-derivatives.ts to use.
 */

export const PINTEREST_PIN_SIZE = { width: 1000, height: 1500 } as const;

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The largest centred 2:3 rectangle inside a source image, in source pixels.
 * Draw it onto a PINTEREST_PIN_SIZE canvas.
 */
export function pinterestCropRect(sourceWidth: number, sourceHeight: number): CropRect {
  if (!(sourceWidth > 0 && sourceHeight > 0 && Number.isFinite(sourceWidth) && Number.isFinite(sourceHeight))) {
    throw new Error('Pinterest crop needs a source width and height above zero');
  }
  const ratio = PINTEREST_PIN_SIZE.width / PINTEREST_PIN_SIZE.height;
  const width = Math.min(sourceWidth, sourceHeight * ratio);
  const height = Math.min(sourceHeight, sourceWidth / ratio);
  return { x: (sourceWidth - width) / 2, y: (sourceHeight - height) / 2, width, height };
}
