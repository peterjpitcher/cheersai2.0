import { permanentRedirect } from "next/navigation";

import { safeNextPath } from "@/lib/auth/email-links";

/** Old address, still in bookmarks. Keeps `next`, so the link's destination survives. */
export default async function LegacyAuthLoginRedirectPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const next = (await searchParams)?.next;
  const safe = safeNextPath(typeof next === "string" ? next : null, "");
  permanentRedirect(safe ? `/login?next=${encodeURIComponent(safe)}` : "/login");
}
