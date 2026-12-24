import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { after } from "next/server";

import { LinkInBioPublicPage } from "@/features/link-in-bio/public";
import { clientIpFromHeaders } from "@/lib/auth/rate-limit";
import { getPublicLinkInBioPageData, isPublicLinkInBioPagePublished } from "@/lib/link-in-bio/public";
import { recordPageView } from "@/lib/link-in-bio/tracking";

/**
 * Public link-in-bio pages use short-lived signed Supabase media URLs and
 * time-sensitive campaign windows, so render them fresh for every request.
 */
export const dynamic = "force-dynamic";

interface LinkInBioPageProps {
  params: Promise<{ slug: string }>;
}

export async function generateMetadata({ params }: LinkInBioPageProps): Promise<Metadata> {
  const { slug } = await params;
  try {
    const published = await isPublicLinkInBioPagePublished(slug.toLowerCase());
    const data = published ? await getPublicLinkInBioPageData(slug.toLowerCase()) : null;
    if (!data?.profile.isPublished) {
      return {
        title: "Link in bio",
      };
    }
    return {
      title: `${data.profile.displayName ?? "Link in bio"} | Cheers`,
      description: data.profile.bio ?? undefined,
    };
  } catch {
    return {
      title: "Link in bio",
    };
  }
}

export default async function LinkInBioPage({ params }: LinkInBioPageProps) {
  const resolved = await params;
  const slug = resolved.slug.toLowerCase();
  // Unpublished and unknown pages return 404 (D-10) before any page data is loaded.
  if (!(await isPublicLinkInBioPagePublished(slug))) {
    notFound();
  }

  const data = await getPublicLinkInBioPageData(slug);

  if (!data) {
    notFound();
  }

  // It may have been unpublished while the data was loading.
  if (!data.profile.isPublished) {
    notFound();
  }

  // Counted after the response, so it never slows or breaks the page. The
  // request headers must be read here: they are not available inside after().
  const ip = clientIpFromHeaders(await headers());
  after(() => recordPageView({ slug, referrer: null, ip }));

  return <LinkInBioPublicPage data={data} />;
}
