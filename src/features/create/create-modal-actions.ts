"use server";

import { listMediaAssets } from "@/lib/library/data";
import { getOwnerSettings } from "@/lib/settings/data";

/** What the Brief step needs: small, so the wizard opens quickly. */
export async function getCreateModalSettings() {
    const ownerSettings = await getOwnerSettings();

    // Extract banner defaults from posting settings. getOwnerSettings()
    // exposes camelCase values under posting.bannerDefaults, while
    // bannerConfigResolver expects DB-shaped snake_case keys.
    const posting = ownerSettings.posting.bannerDefaults;
    const bannerDefaults = {
      banners_enabled: posting.bannersEnabled ?? true,
      banner_position: (posting.bannerPosition ?? 'right') as 'top' | 'bottom' | 'left' | 'right',
      banner_bg: posting.bannerBg ?? '#a57626',
      banner_text_colour: posting.bannerTextColour ?? '#FFFFFF',
    };

    return {
        bannerDefaults,
        // This brand's pre-filled venue for new event posts; empty when not set.
        defaultEventVenue: ownerSettings.posting.defaultEventVenue ?? '',
    };
}

/** The media list, asked for once the wizard reaches the Media step. */
export async function getCreateModalData(includeAssetIds: string[] = []) {
    // Raise the cap above the default: the create wizard lets the user pick from
    // (and restore drafts referencing) a large library, so older assets must stay
    // resolvable rather than dropping off a 100-item window.
    const mediaAssets = await listMediaAssets({ excludeTags: ["Tournament"], limit: 250, includeAssetIds });
    return { mediaAssets };
}
