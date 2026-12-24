/**
 * The parts of the page that are fetched fresh and streamed in behind the
 * buttons. Each fails on its own.
 */

import { createLogger } from '@/lib/logging';
import { campaignPictures, eventPictures, loadCampaignCards, loadWebsiteEvents } from '@/lib/link-in-bio/public';

import { CampaignsSection, EventsSection } from './link-in-bio-public-page';

const logger = createLogger('link-in-bio');

interface LiveSectionProps {
  accountId: string;
  slug: string;
  timezone: string;
}

export async function LiveCampaigns({ accountId, slug, timezone }: LiveSectionProps) {
  const campaigns = await loadCampaignCards(accountId, timezone).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error);
    logger.error('public page left out its campaigns', error instanceof Error ? error : undefined, { accountId, error: message });
    return [];
  });
  return campaigns.length ? <CampaignsSection campaigns={campaignPictures(slug, campaigns)} /> : null;
}

export async function LiveEvents({ accountId, slug, timezone, websiteUrl }: LiveSectionProps & { websiteUrl: string | null }) {
  const { events, failed } = await loadWebsiteEvents(accountId, timezone, websiteUrl);
  return <EventsSection events={eventPictures(slug, events)} websiteUrl={websiteUrl} failed={failed} />;
}
