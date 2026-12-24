import { describe, expect, it } from 'vitest';

import { validateMediaFile } from '@/lib/media/upload';

describe('validateMediaFile', () => {
  it('accepts a JPEG up to the limit and says why others are refused', () => {
    expect(validateMediaFile({ size: 5 * 1024 * 1024, type: 'image/jpeg' })).toBeNull();
    expect(validateMediaFile({ size: 5 * 1024 * 1024 + 1, type: 'image/jpeg' })?.message).toContain('5 MB');
    expect(validateMediaFile({ size: 10, type: 'image/heic' })?.message).toContain('JPEG first');
    expect(validateMediaFile({ size: 10, type: 'video/mp4' })?.message).toContain('Only images');
  });
});
