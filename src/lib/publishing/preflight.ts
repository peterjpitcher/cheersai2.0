import { getTournamentContentIssue } from '@/lib/tournament/content-freshness';
import type { SupabaseClient } from "@supabase/supabase-js";

import { evaluateConnectionMetadata } from "@/lib/connections/metadata";
import { hasTokenValue } from "@/lib/connections/readiness";
import { lintContent } from "@/lib/ai/content-rules";
import type { InstantPostAdvancedOptions } from "@/lib/create/schema";
import type { CreatablePlatform, MetaPlatform } from '@/lib/platforms/registry';
import { PINTEREST_ID_PATTERN, PIN_MESSAGES, pinFieldProblem } from "@/lib/publishing/pin";
import { LINKEDIN_MAX_IMAGES, SEND_MEDIA_MESSAGES } from "@/lib/publishing/send-media";

type Provider = MetaPlatform;
type Placement = "feed" | "story";

interface PublishReadinessIssue {
  code: string;
  message: string;
}

interface PublishReadinessParams {
  supabase: SupabaseClient;
  accountId: string;
  contentId: string;
  platform: CreatablePlatform;
  placement: Placement;
}

const PROVIDER_LABELS: Record<Provider, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
};

const METADATA_LABELS: Record<Provider, string> = {
  facebook: "Facebook Page ID",
  instagram: "Instagram Business Account ID",
};

export async function getPublishReadinessIssues({
  supabase,
  accountId,
  contentId,
  platform,
  placement,
}: PublishReadinessParams): Promise<PublishReadinessIssue[]> {
  if (platform === "linkedin") {
    return getLinkedInReadinessIssues({ supabase, accountId, contentId, platform, placement });
  }

  if (platform === "pinterest") {
    return getPinterestReadinessIssues({ supabase, accountId, contentId, platform, placement });
  }

  const issues: PublishReadinessIssue[] = [];

  const connection = await loadConnection({ supabase, accountId, platform });
  if (!connection) {
    issues.push({
      code: "connection_missing",
      message: `Connect ${PROVIDER_LABELS[platform]} before scheduling this post.`,
    });
  } else {
    if (connection.status === "needs_action") {
      issues.push({
        code: "connection_needs_action",
        message: `${PROVIDER_LABELS[platform]} needs attention before scheduling.`,
      });
    }

    const hasAccessToken = hasTokenValue(connection.access_token) || await hasVaultAccessToken(supabase, connection.id);

    if (!hasAccessToken) {
      issues.push({
        code: "connection_token_missing",
        message: `${PROVIDER_LABELS[platform]} access token is missing. Reconnect to continue.`,
      });
    } else {
      // Prefer token_expires_at (v2); fall back to legacy expires_at
      const effectiveExpiry = connection.token_expires_at ?? connection.expires_at;
      if (effectiveExpiry) {
        const expiry = new Date(effectiveExpiry);
        if (!Number.isNaN(expiry.getTime()) && expiry.getTime() <= Date.now()) {
          issues.push({
            code: "connection_token_expired",
            message: `${PROVIDER_LABELS[platform]} access token has expired. Reconnect to continue.`,
          });
        }
      }
    }

    const metadata = evaluateConnectionMetadata(platform, connection.metadata);
    if (!metadata.complete) {
      issues.push({
        code: "connection_metadata_missing",
        message: `Missing ${METADATA_LABELS[platform]}. Update it in Connections.`,
      });
    }
  }

  const variantData = await loadVariantData({ supabase, contentId });
  const mediaIds = variantData.mediaIds;
  const body = variantData.body;
  const { promptContext, scheduledFor } = await loadContentContext({ supabase, contentId });
  const screeningIssue = await getTournamentContentIssue(supabase, accountId, promptContext);
  if (screeningIssue) issues.push({ code: 'screening_review_required', message: screeningIssue });
  const businessType = await loadBusinessType({ supabase, accountId });
  const lint = lintContent({
    businessType,
    body,
    platform,
    placement,
    context: promptContext,
    advanced: (promptContext?.advanced as Partial<InstantPostAdvancedOptions>) ?? undefined,
    scheduledFor,
  });
  if (!lint.pass) {
    issues.push({
      code: "lint_failed",
      message: "Post copy failed quality checks. Regenerate the content before scheduling.",
    });
  }

  if (placement === "feed" && !body.trim().length) {
    issues.push({
      code: "body_missing",
      message: "Add post copy before scheduling.",
    });
  }

  if (!mediaIds.length) {
    issues.push({
      code: "media_missing",
      message:
        placement === "story"
          ? "Stories require one processed image. Add a story image before scheduling."
          : "Attach at least one media asset before scheduling.",
    });
    return issues;
  }

  if (placement === "story" && mediaIds.length !== 1) {
    issues.push({
      code: "media_story_count",
      message: "Stories can only include one image.",
    });
  }

  const mediaAssets = await loadMediaAssets({ supabase, accountId, mediaIds });
  if (mediaAssets.length !== mediaIds.length) {
    issues.push({
      code: "media_missing_assets",
      message: "One or more media assets are missing. Reattach media before scheduling.",
    });
    return issues;
  }

  if (placement === "story") {
    const asset = mediaAssets[0];
    if (asset?.media_type !== "image") {
      issues.push({
        code: "media_story_type",
        message: "Stories only support images.",
      });
    }

    const storyVariant = resolveDerivedVariant(asset?.derived_variants, "story");
    if (!storyVariant) {
      issues.push({
        code: "media_story_derivative_missing",
        message: "Story image is still processing. Wait for derivatives or choose another image.",
      });
    }
  }

  return issues;
}

interface SendConnectionRow {
  id: string;
  status: string | null;
  platform_account_id: string | null;
  metadata: Record<string, unknown> | null;
}

/**
 * The brand's LinkedIn or Pinterest connection, and why the app could not send
 * through it (null when it can). It needs no post, so the batch scheduling path
 * asks it too, before any post exists. Throws when a lookup fails.
 */
export async function checkSendConnection({
  supabase,
  accountId,
  platform,
}: {
  supabase: SupabaseClient;
  accountId: string;
  platform: "linkedin" | "pinterest";
}): Promise<{ connection: SendConnectionRow | null; issue: PublishReadinessIssue | null }> {
  const { data: connection, error } = await supabase
    .from("social_connections")
    .select("id, status, platform_account_id, metadata")
    .eq("account_id", accountId)
    .eq("provider", platform)
    .maybeSingle<SendConnectionRow>();
  if (error) throw error;
  if (!connection) {
    const message =
      platform === "linkedin"
        ? "Connect LinkedIn before scheduling this post."
        : "Connect Pinterest before scheduling this pin.";
    return { connection: null, issue: { code: "connection_missing", message } };
  }
  // LinkedIn posts as a company page, so that connection needs the page's id too.
  if (
    connection.status !== "active" ||
    (platform === "linkedin" && !connection.platform_account_id) ||
    !(await hasVaultAccessToken(supabase, connection.id))
  ) {
    const label = platform === "linkedin" ? "LinkedIn" : "Pinterest";
    return {
      connection,
      issue: { code: "connection_needs_action", message: `${label} needs reconnecting before scheduling.` },
    };
  }
  return { connection, issue: null };
}

/**
 * LinkedIn's own rules: a connected company page, wording within its limit, up
 * to 20 images (none is fine: a text or link post), and no stories or video.
 */
async function getLinkedInReadinessIssues({
  supabase,
  accountId,
  contentId,
  placement,
}: PublishReadinessParams): Promise<PublishReadinessIssue[]> {
  if (placement === "story") {
    return [{ code: "story_unsupported", message: "LinkedIn has no stories." }];
  }
  const issues: PublishReadinessIssue[] = [];

  const { issue } = await checkSendConnection({ supabase, accountId, platform: "linkedin" });
  if (issue) issues.push(issue);

  const { body, mediaIds } = await loadVariantData({ supabase, contentId });
  const { promptContext, scheduledFor } = await loadContentContext({ supabase, contentId });
  if (!body.trim().length) {
    issues.push({ code: "body_missing", message: "Add post copy before scheduling." });
  }
  const lint = lintContent({
    businessType: await loadBusinessType({ supabase, accountId }),
    body,
    platform: "linkedin",
    placement,
    context: promptContext,
    advanced: (promptContext?.advanced as Partial<InstantPostAdvancedOptions>) ?? undefined,
    scheduledFor,
  });
  if (!lint.pass) {
    const tooLong = lint.issues.some((issue) => issue.code === "char_limit");
    issues.push({
      code: "lint_failed",
      message: tooLong
        ? "LinkedIn posts can be up to 3,000 characters. Shorten it before scheduling."
        : "Post copy failed quality checks. Regenerate the content before scheduling.",
    });
  }

  if (mediaIds.length > LINKEDIN_MAX_IMAGES) {
    issues.push({ code: "media_count", message: SEND_MEDIA_MESSAGES.linkedInCount });
  } else if (mediaIds.length) {
    const assets = await loadMediaAssets({ supabase, accountId, mediaIds });
    if (assets.length !== mediaIds.length) {
      issues.push({ code: "media_missing_assets", message: "One or more media assets are missing. Reattach media before scheduling." });
    } else if (assets.some((asset) => asset.media_type !== "image")) {
      issues.push({ code: "media_type", message: SEND_MEDIA_MESSAGES.linkedInType });
    }
  }
  return issues;
}

/**
 * Pinterest's own rules: a connected account, a description within its limit,
 * one image, a board, an https link, and no stories or video.
 */
async function getPinterestReadinessIssues({
  supabase,
  accountId,
  contentId,
  placement,
}: PublishReadinessParams): Promise<PublishReadinessIssue[]> {
  if (placement === "story") {
    return [{ code: "story_unsupported", message: "Pinterest has no stories." }];
  }
  const issues: PublishReadinessIssue[] = [];

  const { connection, issue } = await checkSendConnection({ supabase, accountId, platform: "pinterest" });
  if (issue) issues.push(issue);

  const { data: variant, error: variantError } = await supabase
    .from("content_variants")
    .select("preview_data")
    .eq("content_item_id", contentId)
    .maybeSingle<{ preview_data: Record<string, unknown> | null }>();
  if (variantError) throw variantError;
  const option = (key: string): string => {
    const value = variant?.preview_data?.[key];
    return typeof value === "string" ? value.trim() : "";
  };
  const fields = pinFieldProblem({ title: option("pinTitle"), link: option("pinLink"), altText: option("pinAltText") });
  if (fields) {
    issues.push({ code: "pin_fields", message: fields });
  }
  const boardId = option("pinBoardId") || String(connection?.metadata?.defaultBoardId ?? "");
  if (!PINTEREST_ID_PATTERN.test(boardId)) {
    issues.push({ code: "board_missing", message: PIN_MESSAGES.boardMissing });
  }

  const { body, mediaIds } = await loadVariantData({ supabase, contentId });
  const { promptContext, scheduledFor } = await loadContentContext({ supabase, contentId });
  if (!body.trim().length) {
    issues.push({ code: "body_missing", message: "Add post copy before scheduling." });
  }
  const lint = lintContent({
    businessType: await loadBusinessType({ supabase, accountId }),
    body,
    platform: "pinterest",
    placement,
    context: promptContext,
    advanced: (promptContext?.advanced as Partial<InstantPostAdvancedOptions>) ?? undefined,
    scheduledFor,
  });
  if (!lint.pass) {
    const tooLong = lint.issues.some((issue) => issue.code === "char_limit");
    issues.push({
      code: "lint_failed",
      message: tooLong
        ? `${PIN_MESSAGES.descriptionTooLong} Shorten it before scheduling.`
        : "Post copy failed quality checks. Regenerate the content before scheduling.",
    });
  }

  if (mediaIds.length !== 1) {
    issues.push({ code: "media_count", message: mediaIds.length ? SEND_MEDIA_MESSAGES.pinCount : PIN_MESSAGES.noImage });
  } else {
    const assets = await loadMediaAssets({ supabase, accountId, mediaIds });
    if (assets.length !== 1) {
      issues.push({ code: "media_missing_assets", message: "One or more media assets are missing. Reattach media before scheduling." });
    } else if (assets[0].media_type !== "image") {
      issues.push({ code: "media_type", message: SEND_MEDIA_MESSAGES.pinType });
    }
  }
  return issues;
}

export async function assertPublishReadiness(params: PublishReadinessParams) {
  const issues = await getPublishReadinessIssues(params);
  if (!issues.length) return;
  const message = issues.map((issue) => issue.message).join(" ");
  throw new Error(message);
}

interface ConnectionRow {
  id: string;
  status: "active" | "expiring" | "needs_action" | null;
  access_token?: string | null;
  token_expires_at: string | null;
  expires_at: string | null;
  metadata: Record<string, unknown> | null;
}

async function loadConnection({
  supabase,
  accountId,
  platform,
}: {
  supabase: SupabaseClient;
  accountId: string;
  platform: Provider;
}): Promise<ConnectionRow | null> {
  const { data, error } = await supabase
    .from("social_connections")
    .select("id, status, access_token, token_expires_at, expires_at, metadata")
    .eq("account_id", accountId)
    .eq("provider", platform)
    .maybeSingle<ConnectionRow>();

  if (error) {
    throw error;
  }

  return data ?? null;
}

/**
 * The brand's business type, which decides whether the venue-only copy checks
 * apply. Unreadable counts as unset, so the checks stay on rather than a post
 * being refused over a profile read.
 */
async function loadBusinessType({
  supabase,
  accountId,
}: {
  supabase: SupabaseClient;
  accountId: string;
}): Promise<string | null> {
  try {
    const { data, error } = await supabase
      .from("brand_profile")
      .select("business_type")
      .eq("account_id", accountId)
      .maybeSingle<{ business_type: string | null }>();
    return error ? null : (data?.business_type ?? null);
  } catch {
    return null;
  }
}

async function hasVaultAccessToken(supabase: SupabaseClient, connectionId: string) {
  const { data, error } = await supabase
    .from("token_vault")
    .select("id")
    .eq("social_connection_id", connectionId)
    .eq("token_type", "access")
    .maybeSingle<{ id: string }>();

  if (error) {
    const code = (error as { code?: string }).code;
    if (code === "PGRST205" || code === "42703" || code === "42P01") {
      return false;
    }
    throw error;
  }

  return Boolean(data?.id);
}

async function loadVariantData({
  supabase,
  contentId,
}: {
  supabase: SupabaseClient;
  contentId: string;
}): Promise<{ mediaIds: string[]; body: string }> {
  const { data, error } = await supabase
    .from("content_variants")
    .select("media_ids, body")
    .eq("content_item_id", contentId)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ media_ids: string[] | null; body: string | null }>();

  if (error) {
    throw error;
  }

  return {
    mediaIds: data?.media_ids ?? [],
    body: data?.body ?? "",
  };
}

async function loadContentContext({
  supabase,
  contentId,
}: {
  supabase: SupabaseClient;
  contentId: string;
}): Promise<{ promptContext: Record<string, unknown> | null; scheduledFor: Date | null }> {
  const { data, error } = await supabase
    .from("content_items")
    .select("prompt_context, scheduled_for")
    .eq("id", contentId)
    .maybeSingle<{ prompt_context: Record<string, unknown> | null; scheduled_for: string | null }>();

  if (error) {
    throw error;
  }

  const scheduledFor = data?.scheduled_for ? new Date(data.scheduled_for) : null;

  return { promptContext: data?.prompt_context ?? null, scheduledFor };
}

interface MediaAssetRow {
  id: string;
  media_type: "image" | "video";
  processed_status: string | null;
  derived_variants: Record<string, unknown> | null;
}

async function loadMediaAssets({
  supabase,
  accountId,
  mediaIds,
}: {
  supabase: SupabaseClient;
  accountId: string;
  mediaIds: string[];
}): Promise<MediaAssetRow[]> {
  // Scoped to the brand: another brand's media id counts as missing media.
  const { data, error } = await supabase
    .from("media_assets")
    .select("id, media_type, processed_status, derived_variants")
    .eq("account_id", accountId)
    .in("id", mediaIds)
    .returns<MediaAssetRow[]>();

  if (error) {
    throw error;
  }

  return data ?? [];
}

function resolveDerivedVariant(variants: Record<string, unknown> | null | undefined, key: string) {
  if (!variants || typeof variants !== "object") {
    return null;
  }
  const value = variants[key];
  return typeof value === "string" && value.length ? value : null;
}
