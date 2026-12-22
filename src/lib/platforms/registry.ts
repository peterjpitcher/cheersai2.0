/**
 * The one definition of the platforms CheersAI knows about, and which of them a
 * brand may use (tasks/SPEC-linkedin-pinterest-and-new-brands.md, Piece 2).
 * Pure and safe to import from client components.
 *
 * LinkedIn and Pinterest are per brand: a switched-on brand can connect them,
 * create posts and have the platform-send cron send them.
 * Not to be confused with src/lib/providers/registry.ts, the publish adapters.
 */

import type { BrandFeatures } from '@/lib/auth/types';

/** Every platform value the app may store, in display order. */
export const PLATFORMS = ['facebook', 'instagram', 'linkedin', 'pinterest'] as const;
export type Platform = (typeof PLATFORMS)[number];

/** The Meta platforms: the ones with a sign-in, a publisher and copy rules today. */
export const META_PLATFORMS = ['facebook', 'instagram'] as const;
export type MetaPlatform = (typeof META_PLATFORMS)[number];

/** The platforms content can be made for: all of them, subject to the brand's switches. */
export const CREATABLE_PLATFORMS = PLATFORMS;
export type CreatablePlatform = Platform;

export const PLATFORM_LABELS: Record<Platform, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
  pinterest: 'Pinterest',
};

type PlatformSwitches = Pick<BrandFeatures, 'linkedin' | 'pinterest'>;

export function isPlatform(value: unknown): value is Platform {
  return (PLATFORMS as readonly unknown[]).includes(value);
}

export function isMetaPlatform(value: unknown): value is MetaPlatform {
  return (META_PLATFORMS as readonly unknown[]).includes(value);
}

export function isCreatablePlatform(value: unknown): value is CreatablePlatform {
  return (CREATABLE_PLATFORMS as readonly unknown[]).includes(value);
}

/**
 * The platforms a brand's switches allow: Facebook and Instagram always,
 * LinkedIn and Pinterest only when switched on. No switches means Meta only.
 */
export function platformsForBrand(features?: PlatformSwitches | null): Platform[] {
  return PLATFORMS.filter((platform) => {
    if (platform === 'linkedin') return features?.linkedin === true;
    if (platform === 'pinterest') return features?.pinterest === true;
    return true;
  });
}

/** The platforms a brand may pick, schedule or filter by. */
export function creatablePlatformsForBrand(features?: PlatformSwitches | null): CreatablePlatform[] {
  return platformsForBrand(features);
}

/**
 * A real platform value this brand may not act on, because its switch is off.
 * A missing or unknown value is left to whatever already happens.
 */
export function isBlockedPlatform(value: unknown, features?: PlatformSwitches | null): boolean {
  return isPlatform(value) && !platformsForBrand(features).includes(value);
}
