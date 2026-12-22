/**
 * The one definition of the platforms CheersAI knows about, and which of them a
 * brand may use (tasks/SPEC-linkedin-pinterest-and-new-brands.md, Piece 2).
 * Pure and safe to import from client components.
 *
 * LinkedIn and Pinterest are groundwork only: the database accepts the values
 * and a brand can be switched on, but nothing can create, schedule or send
 * content for them until their own connection, sender and copy rules exist.
 * Not to be confused with src/lib/providers/registry.ts, the publish adapters.
 */

import type { BrandFeatures } from '@/lib/auth/types';

/** Every platform value the app may store, in display order. */
export const PLATFORMS = ['facebook', 'instagram', 'linkedin', 'pinterest'] as const;
export type Platform = (typeof PLATFORMS)[number];

/** The Meta platforms: the ones with a sign-in, a publisher and copy rules today. */
export const META_PLATFORMS = ['facebook', 'instagram'] as const;
export type MetaPlatform = (typeof META_PLATFORMS)[number];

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

/**
 * A real platform value that nothing can publish yet. Use it to skip such a row
 * while leaving a missing or unknown value to whatever already happens.
 */
export function isUnbuiltPlatform(value: unknown): value is Exclude<Platform, MetaPlatform> {
  return isPlatform(value) && !isMetaPlatform(value);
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
 * The platforms a brand may pick or filter by: allowed by its switches and able
 * to have content made for it. Only Meta qualifies today, whatever the switches
 * say. A later piece adds its platform here once it can be published.
 */
export function creatablePlatformsForBrand(features?: PlatformSwitches | null): MetaPlatform[] {
  return platformsForBrand(features).filter(isMetaPlatform);
}
