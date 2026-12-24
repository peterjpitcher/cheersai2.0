import type { SupabaseClient } from "@supabase/supabase-js";

import { mustRead } from "@/lib/supabase/read";

/**
 * `content_media_attachments` still points at the old `media_library` table, and
 * not every picture has a row there. This adds the missing ones, so any picture
 * of the brand can be attached to a post. It goes when the foreign key moves to
 * `media_assets`.
 *
 * Returns false when an id is not one of this brand's pictures. Needs the
 * service client. A failed read or write throws.
 */
export async function ensureLibraryCopies(
  service: SupabaseClient,
  accountId: string,
  assetIds: readonly string[],
): Promise<boolean> {
  const ids = [...new Set(assetIds)];
  if (!ids.length) return true;

  const assets = await mustRead(
    service
      .from("media_assets")
      .select("id, file_name, storage_path, mime_type, size_bytes, tags")
      .eq("account_id", accountId)
      .in("id", ids),
    "the chosen pictures",
  );
  if ((assets ?? []).length !== ids.length) return false;

  const copies = await mustRead(
    service.from("media_library").select("id").eq("account_id", accountId).in("id", ids),
    "the chosen pictures",
  );
  const held = new Set((copies ?? []).map((row) => row.id as string));

  for (const asset of assets ?? []) {
    if (held.has(asset.id as string)) continue;
    const { error } = await service.from("media_library").insert({
      id: asset.id,
      account_id: accountId,
      file_name: asset.file_name,
      file_url: asset.storage_path,
      file_type: asset.mime_type ?? "image/jpeg",
      file_size_bytes: asset.size_bytes,
      tags: asset.tags ?? [],
    });
    // 23505: another request added it first.
    if (error && error.code !== "23505") throw error;
  }
  return true;
}
