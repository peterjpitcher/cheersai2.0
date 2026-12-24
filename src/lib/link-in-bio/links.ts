/** Rules for the links a public page sends visitors to. */

const CAMPAIGN_TAGS = { utm_source: 'instagram', utm_medium: 'bio', utm_campaign: 'link_in_bio' } as const;

function webUrl(href: string): URL | null {
  try {
    const url = new URL(href);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function isMapOrMessage(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return (
    /(^|\.)(wa\.me|whatsapp\.com)$/.test(host)
    || host === 'maps.app.goo.gl'
    || host.startsWith('maps.')
    || (/(^|\.)google\.[a-z.]+$/.test(host) && url.pathname.startsWith('/maps'))
  );
}

/** Phone, WhatsApp and map links hand over to an app, so they open in place. */
export function opensInPlace(href: string): boolean {
  const url = webUrl(href);
  return !url || isMapOrMessage(url);
}

/**
 * Adds campaign tags so the venue's own website can tell where the visit came
 * from. Links that are already tagged, maps and social profiles are left alone.
 */
export function withCampaignTags(href: string): string {
  const url = webUrl(href);
  if (!url || isMapOrMessage(url)) return href;
  if (/(^|\.)(facebook\.com|instagram\.com|goo\.gl)$/.test(url.hostname.toLowerCase())) return href;
  if ([...url.searchParams.keys()].some((key) => key.startsWith('utm_'))) return href;
  for (const [key, value] of Object.entries(CAMPAIGN_TAGS)) url.searchParams.set(key, value);
  return url.toString();
}
