import { describe, expect, it } from 'vitest';

import {
  META_PLATFORMS,
  PLATFORMS,
  PLATFORM_LABELS,
  creatablePlatformsForBrand,
  isBlockedPlatform,
  isMetaPlatform,
  isPlatform,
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

  it('offers LinkedIn and Pinterest to a switched-on brand only', () => {
    expect(creatablePlatformsForBrand(ON)).toEqual(['facebook', 'instagram', 'linkedin', 'pinterest']);
    expect(creatablePlatformsForBrand({ linkedin: false, pinterest: true })).toEqual(['facebook', 'instagram', 'pinterest']);
    expect(creatablePlatformsForBrand(OFF)).toEqual(['facebook', 'instagram']);
    expect(creatablePlatformsForBrand(null)).toEqual(['facebook', 'instagram']);
  });

  it('blocks a platform the brand may not act on, and leaves unknown values alone', () => {
    expect(isBlockedPlatform('linkedin', OFF)).toBe(true);
    expect(isBlockedPlatform('linkedin', ON)).toBe(false);
    expect(isBlockedPlatform('pinterest', ON)).toBe(false);
    expect(isBlockedPlatform('pinterest', OFF)).toBe(true);
    expect(isBlockedPlatform('facebook', OFF)).toBe(false);
    expect(isBlockedPlatform(null, OFF)).toBe(false);
    expect(isBlockedPlatform('gbp', OFF)).toBe(false);
  });

  it('tells stored values apart', () => {
    expect(isPlatform('linkedin')).toBe(true);
    expect(isPlatform('gbp')).toBe(false);
    expect(isPlatform(null)).toBe(false);
    expect(isMetaPlatform('instagram')).toBe(true);
    expect(isMetaPlatform('pinterest')).toBe(false);
  });
});
