import { describe, expect, it } from 'vitest';

import {
  META_PLATFORMS,
  PLATFORMS,
  PLATFORM_LABELS,
  creatablePlatformsForBrand,
  isMetaPlatform,
  isPlatform,
  isUnbuiltPlatform,
  platformsForBrand,
} from '@/lib/platforms/registry';

const OFF = { linkedin: false, pinterest: false };
const ON = { linkedin: true, pinterest: true };

describe('platform registry', () => {
  it('lists every platform in order, each with a label', () => {
    expect(PLATFORMS).toEqual(['facebook', 'instagram', 'linkedin', 'pinterest']);
    expect(META_PLATFORMS).toEqual(['facebook', 'instagram']);
    expect(PLATFORMS.map((platform) => PLATFORM_LABELS[platform])).toEqual(['Facebook', 'Instagram', 'LinkedIn', 'Pinterest']);
  });

  it('gives a brand with no switches, or none known, Facebook and Instagram only', () => {
    expect(platformsForBrand(OFF)).toEqual(['facebook', 'instagram']);
    expect(platformsForBrand(null)).toEqual(['facebook', 'instagram']);
    expect(platformsForBrand(undefined)).toEqual(['facebook', 'instagram']);
  });

  it('adds LinkedIn and Pinterest only when their own switch is on', () => {
    expect(platformsForBrand({ linkedin: true, pinterest: false })).toEqual(['facebook', 'instagram', 'linkedin']);
    expect(platformsForBrand({ linkedin: false, pinterest: true })).toEqual(['facebook', 'instagram', 'pinterest']);
    expect(platformsForBrand(ON)).toEqual(['facebook', 'instagram', 'linkedin', 'pinterest']);
  });

  it('offers nothing but Facebook and Instagram to pick, even with both switches on', () => {
    expect(creatablePlatformsForBrand(ON)).toEqual(['facebook', 'instagram']);
    expect(creatablePlatformsForBrand(OFF)).toEqual(['facebook', 'instagram']);
  });

  it('tells stored values apart', () => {
    expect(isPlatform('linkedin')).toBe(true);
    expect(isPlatform('gbp')).toBe(false);
    expect(isPlatform(null)).toBe(false);
    expect(isMetaPlatform('instagram')).toBe(true);
    expect(isMetaPlatform('pinterest')).toBe(false);
    expect(isUnbuiltPlatform('pinterest')).toBe(true);
    expect(isUnbuiltPlatform('facebook')).toBe(false);
    expect(isUnbuiltPlatform(null)).toBe(false);
  });
});
