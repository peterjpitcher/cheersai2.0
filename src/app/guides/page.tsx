import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { listGuides } from '@/content/guides';
import { GuidesIndexPage } from '@/features/guides/guides-index-page';
import { guidesVisible } from '@/lib/guides/guides';
import { guidesIndexMetadata } from '@/lib/marketing/metadata';
import { frontDoorCta, indexable } from '@/lib/signup/front-door';
import { getSignupSwitchForCachedPage } from '@/lib/signup/switch';

/**
 * `/guides` (SPEC-homepage-and-guides §3): every guide, grouped by category.
 * Not found while there are no guides. Served from the cache and rebuilt at
 * most once a minute. After the sign-up switch changes, the first visitor after
 * that minute can still get the old call to action while the page is rebuilt.
 * /signup itself always reads the live switch.
 */
export const revalidate = 60;

export function generateMetadata(): Metadata {
  // With no guides the page is only a 404: it keeps the site-wide noindex.
  if (!guidesVisible(listGuides())) return {};
  return indexable(guidesIndexMetadata());
}

export default async function GuidesPage(): Promise<React.JSX.Element> {
  const guides = listGuides();
  if (!guidesVisible(guides)) notFound();
  return <GuidesIndexPage guides={guides} cta={frontDoorCta(await getSignupSwitchForCachedPage())} />;
}
