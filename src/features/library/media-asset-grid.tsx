import { MediaAssetGridClient } from "@/features/library/media-asset-grid-client";
import { listMediaPage } from "@/lib/library/data";

export async function MediaAssetGrid() {
  const page = await listMediaPage();

  return (
    <MediaAssetGridClient
      assets={page.items}
      availableTags={page.availableTags ?? []}
      total={page.total}
      nextCursor={page.nextCursor}
    />
  );
}
