/**
 * The one definition of the platforms CheersAI knows about, and which of them a
 * brand may use (tasks/SPEC-linkedin-pinterest-and-new-brands.md, Piece 2).
 * Pure and safe to import from client components.
 *
 * LinkedIn is built: a switched-on brand can connect a company page, create
 * posts and have the platform-send cron send them. Pinterest is groundwork
 * only: nothing can create, schedule or send content for it yet.
 * Not to be confused with src/lib/providers/registry.ts, the publish adapters.
 */

import type { BrandFeatures } from '@/lib/auth/types';

/** Every platform value the app may store, in display order. */
export const PLATFORMS = ['facebook', 'instagram', 'linkedin', 'pinterest'] as const;
export type Platform = (typeof PLATFORMS)[number];

/** The Meta platforms: the ones with a sign-in, a publisher and copy rules today. */
export const META_PLATFORMS = ['facebook', 'instagram'] as const;
export type MetaPlatform = (typeof META_PLATFORMS)[number];

/** The platforms content can be made for. Pinterest joins when it can be sent. */
export const CREATABLE_PLATFORMS = ['facebook', 'instagram', 'linkedin'] as const;
export type CreatablePlatform = (typeof CREATABLE_PLATFORMS)[number];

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
 * A real platform value that nothing can publish yet. Use it to skip such a row
 * while leaving a missing or unknown value to whatever already happens.
 */
export function isUnbuiltPlatform(value: unknown): value is Exclude<Platform, CreatablePlatform> {
  return isPlatform(value) && !isCreatablePlatform(value);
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

/**
 * The platforms a brand may pick, schedule or filter by: allowed by its
 * switches and able to have content made for it.
 */
export function creatablePlatformsForBrand(features?: PlatformSwitches | null): CreatablePlatform[] {
  return platformsForBrand(features).filter(isCreatablePlatform);
}

/**
 * A real platform value this brand may not act on: its switch is off, or nothing
 * can publish it yet. A missing or unknown value is left to whatever already
 * happens.
 */
export function isBlockedPlatform(value: unknown, features?: PlatformSwitches | null): boolean {
  return isPlatform(value) && !(creatablePlatformsForBrand(features) as Platform[]).includes(value);
}
