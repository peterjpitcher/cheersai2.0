import { GUIDE_CATEGORIES, type GuideCategory } from '@/content/guides/categories';
import type { Guide, IsoDate } from '@/content/guides/types';

/**
 * Lookups the guide pages, the homepage, the sitemap and the share images
 * share. Everything takes the list of guides as an argument, so tests can pass
 * a fixture instead of the real list.
 */

export const GUIDES_PATH = '/guides';

export function guidePath(slug: string): string {
  return `${GUIDES_PATH}/${slug}`;
}

/** The guide's share image (src/app/og/guides/[slug]/route.tsx). */
export function guideImagePath(slug: string): string {
  return `/og/guides/${slug}`;
}

/**
 * Whether the guides are public: they are whenever there is at least one, so
 * an empty /guides is never shown or linked (the sign-up switch plays no part,
 * SPEC-homepage-and-guides §3).
 */
export function guidesVisible(guides: readonly Guide[]): boolean {
  return guides.length > 0;
}

export function findGuide(guides: readonly Guide[], slug: string): Guide | undefined {
  return guides.find((guide) => guide.slug === slug);
}

/** Most recently updated first, then by title. */
export function byNewest(a: Guide, b: Guide): number {
  if (a.updated !== b.updated) return a.updated < b.updated ? 1 : -1;
  return a.title.localeCompare(b.title, 'en-GB');
}

export interface GuideGroup {
  readonly category: GuideCategory;
  readonly guides: readonly Guide[];
}

/** The guides under each category, in category order, leaving out empty categories. */
export function guidesByCategory(guides: readonly Guide[]): GuideGroup[] {
  return GUIDE_CATEGORIES.map((category) => ({
    category,
    guides: guides.filter((guide) => guide.category === category.id).sort(byNewest),
  })).filter((group) => group.guides.length > 0);
}

/**
 * The guides the homepage shows as cards: the slugs it names, in that order,
 * then the newest of the rest. Naming them matters because every guide shares
 * one date, so "newest" alone falls back to title order and picks by accident.
 * A named slug that is not a guide is skipped.
 */
export function featuredGuides(guides: readonly Guide[], slugs: readonly string[], limit = 3): Guide[] {
  const named = slugs
    .map((slug) => findGuide(guides, slug))
    .filter((guide): guide is Guide => guide !== undefined);
  const rest = guides.filter((guide) => !named.includes(guide)).sort(byNewest);
  return [...named, ...rest].slice(0, limit);
}

/**
 * Guides to suggest after an article: the ones it names first, then others in
 * the same category, then the rest, newest first, never the article itself.
 * Four, because every article names four and each one is a link that helps
 * search engines find the guide it points to.
 */
export function relatedGuides(guide: Guide, guides: readonly Guide[], limit = 4): Guide[] {
  const others = guides.filter((other) => other.slug !== guide.slug);
  const named = (guide.related ?? [])
    .map((slug) => others.find((other) => other.slug === slug))
    .filter((other): other is Guide => other !== undefined);
  const sameCategory = others.filter((other) => other.category === guide.category).sort(byNewest);
  const rest = others.filter((other) => other.category !== guide.category).sort(byNewest);

  const chosen: Guide[] = [];
  for (const candidate of [...named, ...sameCategory, ...rest]) {
    if (chosen.length >= limit) break;
    if (!chosen.includes(candidate)) chosen.push(candidate);
  }
  return chosen;
}

/** The most recent update across the guides, or null when there are none. */
export function lastUpdated(guides: readonly Guide[]): IsoDate | null {
  return guides.reduce<IsoDate | null>(
    (latest, guide) => (latest === null || guide.updated > latest ? guide.updated : latest),
    null,
  );
}
