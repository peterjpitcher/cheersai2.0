/** The buttons a page can have, and the fixed list of things a tap can be counted as. */

import { withCampaignTags } from './links';
import { toInternationalPhone } from './phone';
import type { LinkInBioProfile } from './types';

export const TAP_KINDS = [
  'book', 'call', 'menu', 'directions', 'whatsapp', 'parking',
  'event', 'events_all', 'campaign', 'tile', 'social', 'website',
] as const;

export type TapKind = (typeof TAP_KINDS)[number];

export const TAP_KIND_LABELS: Record<TapKind, string> = {
  book: 'Book a table',
  call: 'Call us',
  menu: 'See our menu',
  directions: 'Find us',
  whatsapp: 'WhatsApp us',
  parking: 'Book parking',
  event: 'Events',
  events_all: 'See all events',
  campaign: 'Offers and updates',
  tile: 'Quick links',
  social: 'Social media',
  website: 'Website',
};

/** The actions an owner can put first, in the order used when none is picked. */
export const PRIMARY_ACTIONS = ['book', 'call', 'menu', 'directions', 'whatsapp', 'parking'] as const;

export type PrimaryAction = (typeof PRIMARY_ACTIONS)[number];

export interface PageLink {
  id: string;
  kind: TapKind;
  label: string;
  href: string;
}

function actionHref(profile: LinkInBioProfile, action: PrimaryAction): string | null {
  switch (action) {
    case 'book':
      return profile.bookingUrl ? withCampaignTags(profile.bookingUrl) : null;
    case 'menu':
      return profile.menuUrl ? withCampaignTags(profile.menuUrl) : null;
    case 'parking':
      return profile.parkingUrl ? withCampaignTags(profile.parkingUrl) : null;
    case 'directions':
      return profile.directionsUrl || null;
    case 'call': {
      const phone = toInternationalPhone(profile.phoneNumber);
      return phone ? `tel:${phone}` : null;
    }
    case 'whatsapp': {
      const phone = toInternationalPhone(profile.whatsappNumber);
      return phone ? `https://wa.me/${phone.replace('+', '')}` : null;
    }
  }
}

/** The page's main buttons, the owner's choice (Book a table by default) first. */
export function pageActions(profile: LinkInBioProfile): PageLink[] {
  const chosen = PRIMARY_ACTIONS.find((action) => action === profile.theme?.primaryAction) ?? 'book';
  return [chosen, ...PRIMARY_ACTIONS.filter((action) => action !== chosen)].flatMap((action) => {
    const href = actionHref(profile, action);
    return href ? [{ id: action, kind: action, label: TAP_KIND_LABELS[action], href }] : [];
  });
}

export function socialLinks(profile: LinkInBioProfile): PageLink[] {
  const links: PageLink[] = [];
  if (profile.facebookUrl) links.push({ id: 'facebook', kind: 'social', label: 'Facebook', href: profile.facebookUrl });
  if (profile.instagramUrl) links.push({ id: 'instagram', kind: 'social', label: 'Instagram', href: profile.instagramUrl });
  if (profile.websiteUrl) links.push({ id: 'website', kind: 'website', label: 'Website', href: withCampaignTags(profile.websiteUrl) });
  return links;
}
