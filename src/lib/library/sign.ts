import { createHash } from "node:crypto";

import { unstable_cache } from "next/cache";

import { MEDIA_BUCKET } from "@/lib/constants";

/** How long a picture link works for. */
const LINK_TTL_SECONDS = 24 * 60 * 60;
/**
 * How long the same links are handed out again, so a browser can keep the
 * pictures. A link is therefore always good for at least the other half of its
 * life, which keeps a page left open working.
 */
const REUSE_SECONDS = 12 * 60 * 60;

interface SigningClient {
  storage: {
    from(bucket: string): {
      createSignedUrls(
        paths: string[],
        expiresIn: number,
      ): PromiseLike<{
        data: Array<{ path: string | null; signedUrl: string | null; error: string | null }> | null;
        error: unknown;
      }>;
    };
  };
}

/** Links already handed out by this server instance in the current time slot, by path. */
const held = new Map<string, string>();
let heldSlot = -1;

export function forgetSignedLinks(): void {
  held.clear();
}

/**
 * Signed links for stored pictures, in one request. Call it only with paths
 * read from rows this brand owns. A path that cannot be signed is left out; a
 * failed request throws.
 */
export async function signMediaPaths(client: SigningClient, paths: readonly string[]): Promise<Map<string, string>> {
  const slot = Math.floor(Date.now() / (REUSE_SECONDS * 1000));
  if (slot !== heldSlot) {
    held.clear();
    heldSlot = slot;
  }
  const asked = [...new Set(paths.filter(Boolean))];
  // A picture keeps its link whichever list it appears in.
  const links = new Map<string, string>();
  for (const path of asked) {
    const link = held.get(path);
    if (link) links.set(path, link);
  }
  const wanted = asked.filter((path) => !links.has(path)).sort();
  if (!wanted.length) return links;

  const sign = async (): Promise<Array<[string, string]>> => {
    const { data, error } = await client.storage.from(MEDIA_BUCKET).createSignedUrls(wanted, LINK_TTL_SECONDS);
    if (error || !data) throw error ?? new Error("Could not sign picture links");
    return data.flatMap((entry) =>
      entry?.path && entry.signedUrl && !entry.error ? [[entry.path, entry.signedUrl] as [string, string]] : [],
    );
  };

  // The data cache is shared between server instances. The time slot is part of
  // the key, so an old entry is never served after its slot has passed.
  const key = createHash("sha256").update(wanted.join("\n")).digest("hex");
  let fresh: Array<[string, string]>;
  try {
    fresh = await unstable_cache(sign, ["media-links", String(slot), key], { revalidate: REUSE_SECONDS })();
  } catch {
    // Outside a request there is no data cache; a real signing failure throws again here.
    fresh = await sign();
  }
  for (const [path, link] of fresh) {
    held.set(path, link);
    links.set(path, link);
  }
  return links;
}
