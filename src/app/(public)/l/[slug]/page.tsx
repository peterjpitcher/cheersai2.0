import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { env } from "@/env";
import { LinkInBioPublicPage, LiveCampaigns, LiveEvents, TapCounter } from "@/features/link-in-bio/public";
import { pageColours } from "@/lib/link-in-bio/colours";
import { getLinkPageShell, getPublishedPage, type LinkPageShell } from "@/lib/link-in-bio/public";
import { PICTURE_PATH } from "@/lib/link-in-bio/pictures";

interface LinkInBioPageProps {
  params: Promise<{ slug: string }>;
}

/**
 * Rendered for every request (saved parts are kept by tag, see
 * src/lib/link-in-bio/cache.ts). Whether the page is published is asked first
 * and never kept, so an unpublished or unknown page is a 404 at once.
 */
async function loadPage({ params }: LinkInBioPageProps): Promise<LinkPageShell | null> {
  await connection();
  const slug = (await params).slug.toLowerCase();
  const published = await getPublishedPage(slug);
  return published ? getLinkPageShell(published.accountId, slug) : null;
}

/** The address scrapers fetch the share picture from; they need it in full. */
function sharePicture(shell: LinkPageShell): string | null {
  const url = shell.heroMedia?.url ?? shell.logoMedia?.url;
  if (!url) return null;
  if (!url.startsWith(PICTURE_PATH)) return url;
  return `${env.client.NEXT_PUBLIC_SITE_URL.replace(/\/+$/, "")}${url.replace(/([?&]w=)\d+/, "$11200")}`;
}

export async function generateMetadata(props: LinkInBioPageProps): Promise<Metadata> {
  try {
    const shell = await loadPage(props);
    if (!shell) return { title: "Link in bio" };

    const { profile } = shell;
    // The venue's name alone: the page is theirs.
    const title = profile.displayName ?? "Link in bio";
    const description = profile.bio ?? undefined;
    const picture = sharePicture(shell);
    const images = picture ? [picture] : undefined;
    const url = `${env.client.NEXT_PUBLIC_SITE_URL.replace(/\/+$/, "")}/l/${profile.slug}`;

    return {
      title: { absolute: title },
      description,
      alternates: { canonical: url },
      openGraph: { type: "website", title, description, url, siteName: title, images },
      twitter: { card: shell.heroMedia ? "summary_large_image" : "summary", title, description, images },
    };
  } catch {
    return { title: "Link in bio" };
  }
}

export async function generateViewport(props: LinkInBioPageProps): Promise<Viewport> {
  try {
    const shell = await loadPage(props);
    return shell ? { themeColor: pageColours(shell.profile.theme?.primaryColor, null).background } : {};
  } catch {
    return {};
  }
}

export default async function LinkInBioPage(props: LinkInBioPageProps) {
  const shell = await loadPage(props);
  if (!shell) {
    notFound();
  }

  const { profile, timezone } = shell;
  const live = { accountId: profile.accountId, slug: profile.slug, timezone };

  return (
    <>
      <LinkInBioPublicPage
        data={{
          profile,
          tiles: shell.tiles,
          campaigns: [],
          logoMedia: shell.logoMedia,
          heroMedia: shell.heroMedia,
        }}
        live={
          <>
            <Suspense fallback={null}>
              <LiveCampaigns {...live} />
            </Suspense>
            <Suspense fallback={null}>
              <LiveEvents {...live} websiteUrl={profile.websiteUrl} />
            </Suspense>
          </>
        }
      />
      <TapCounter slug={profile.slug} />
    </>
  );
}
