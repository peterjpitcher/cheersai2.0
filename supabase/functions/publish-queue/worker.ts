/// <reference lib="dom" />

import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { DateTime } from "https://esm.sh/luxon@3.7.2";

import {
    UNCONFIRMED_ERROR_CODE,
    UNCONFIRMED_MESSAGE,
} from "../_shared/publish-unconfirmed.ts";
import { legacyTournamentContentIssue } from "./tournament-freshness.ts";
import { decryptVaultToken } from "./vault-decrypt.ts";
import {
    BRAND_POOL_SIZE, CLAIM_WINDOW_MS, EMAIL_TIMEOUT_MS, isTimeout, LATE_LIMIT_MS, PROBE_TIMEOUT_MS,
    RENDER_TIMEOUT_MS, RESULT_WRITE_PAUSE_MS, STUCK_AFTER_MINUTES, timedFetch, TOO_LATE_MESSAGE,
} from "./limits.ts";
import { publishToFacebook } from "./providers/facebook.ts";
import { publishToInstagram } from "./providers/instagram.ts";
import { resolveConnectionMetadata } from "./metadata.ts";
import {
    mayPublish,
    resolveEntitlement,
    type EntitlementInput,
    type EntitlementState,
    type StripeSubscriptionStatus,
} from "./entitlement.ts";
import {
    compactMetaGraphError,
    getMetaGraphErrorDetails,
    isAmbiguousMetaAuthorizationFailure,
    isExplicitMetaConnectionFailure,
    isRetryableMetaGraphFailure,
    MetaGraphApiError,
    type MetaGraphErrorDetails,
} from "./providers/meta-error.ts";
import type {
    ProviderMedia,
    ProviderPlatform,
    ProviderPlacement,
    ProviderPublishRequest,
    ProviderPublishResult,
} from "./providers/types.ts";
import {
    bannerConfigResolver,
    type AccountBannerDefaults,
    type BannerPosition,
    type PostBannerOverrides,
    type ResolvedConfig,
} from "./banner-config.ts";
import { extractCampaignTiming, getProximityLabel, getStoryBookingPrompt } from "./banner-label.ts";

export interface PublishJobPayload {
    source?: string;
}

export interface PublishRunResult {
    processed: number;
    results?: Array<{ id: string; status: string; error?: unknown }>;
    /** The due jobs could not be read, so nothing was sent. */
    error?: unknown;
    /** Smaller steps that failed; what was due has still been handled. */
    warnings?: string[];
}

export interface PublishJobRow {
    id: string;
    content_item_id: string;
    status: string;
    next_attempt_at: string | null;
    attempt: number | null;
    placement: "feed" | "story";
    variant_id: string;
}

type StuckJobRow = {
    id: string;
    content_item_id: string;
    attempt: number | null;
    placement: "feed" | "story";
    provider_response: unknown;
    updated_at: string;
}

type ContentStatus = "draft" | "scheduled" | "queued" | "publishing" | "posted" | "failed";

type VariantRow = {
    id: string;
    content_item_id: string;
    body: string | null;
    media_ids: string[] | null;
    preview_data: Record<string, unknown> | null;
    banner_enabled: boolean | null;
    banner_text_override: string | null;
    banner_position: BannerPosition | null;
    banner_bg: string | null;
    banner_text_colour: string | null;
};

type PostingDefaultsRow = {
    banners_enabled: boolean;
    banner_position: BannerPosition;
    banner_bg: string;
    banner_text_colour: string;
};

type ConnectionStatus = "active" | "expiring" | "needs_action";

type ContentRow = {
    id: string;
    account_id: string;
    status: string;
    deleted_at: string | null;
    platform: ProviderPlatform;
    placement: "feed" | "story";
    scheduled_for: string | null;
    prompt_context: Record<string, unknown> | null;
    campaigns: {
        name: string | null;
        campaign_type: string | null;
        metadata: Record<string, unknown> | null;
    } | null;
}

type ScheduledContentRow = {
    id: string;
    account_id: string;
    platform: ProviderPlatform;
    scheduled_for: string | null;
    placement: "feed" | "story";
}

type ConnectionRow = {
    id: string;
    provider: ProviderPlatform;
    status: ConnectionStatus;
    access_token: string | null;
    token_load_error?: string | null;
    refresh_token: string | null;
    token_expires_at: string | null;
    expires_at: string | null;
    display_name: string | null;
    metadata: Record<string, unknown> | null;
}

type MediaRow = {
    id: string;
    storage_path: string;
    media_type: "image" | "video";
    mime_type: string | null;
    derived_variants: Record<string, unknown> | null;
    processed_status?: string | null;
}

type NewPublishJobRow = {
    account_id: string;
    idempotency_key: string;
    content_item_id: string;
    variant_id: string;
    status: "queued";
    next_attempt_at: string;
    placement: "feed" | "story";
};

/** Shown on the held post in the planner and in the activity feed. */
const HOLD_MESSAGES: Partial<Record<EntitlementState, string>> = {
    lapsed: "On hold: this brand's subscription has lapsed. Future posts go out once an owner restarts it from Billing; past-due posts will need rescheduling.",
    incomplete: "On hold: this brand has not finished setting up billing. An owner can finish it from Billing.",
    suspended: "On hold: this brand is paused. Contact CheersAI support.",
    archived: "On hold: this brand has been closed.",
};

/**
 * Postgres "undefined column" (42703, what PostgREST returns for a select of a
 * column that does not exist) or PostgREST's schema-cache miss (PGRST204).
 * Mirrors isSchemaMissingError in src/lib/supabase/errors.ts for columns.
 */
export function isMissingColumnError(error: unknown): boolean {
    if (typeof error !== "object" || error === null) return false;
    const code = (error as { code?: string }).code;
    return code === "42703" || code === "PGRST204";
}

/** A database or storage read that failed: the post is fine and is tried again. */
export class ReadError extends Error {
    constructor(what: string) {
        super(`Could not read ${what}`);
        this.name = "ReadError";
    }
}

/**
 * Whether Meta certainly did not create the post: it answered, and refused.
 * A time-out, a dropped connection, a 5xx, its "unknown error" codes and an
 * answer with no post id all leave that open.
 */
function isProvablyRefused(graph: MetaGraphErrorDetails | null): boolean {
    const status = graph?.status ?? null;
    // -1, 1 and 2 are Meta's "unknown error" and "service unavailable" codes.
    return status !== null && status >= 400 && status < 500 && status !== 408 && ![-1, 1, 2].includes(graph?.code ?? 0);
}

/** What is kept on a job when Meta accepted the post and the result would not save. */
function unsavedReference(response: ProviderPublishResult) {
    return {
        externalId: response.externalId,
        publishedAt: response.publishedAt,
        detail: "Posted, but the result could not be saved",
    };
}

/** How far a claimed job got, kept on the job so a run that dies can be read back. */
function sendStage(providerResponse: unknown): string | null {
    const send = (providerResponse as { send?: { stage?: unknown } } | null)?.send;
    return typeof send?.stage === "string" ? send.stage : null;
}

const RESULT_WRITE_ATTEMPTS = 3;
const JOB_PAGE_SIZE = 50;
/** A backstop, far above any real backlog. */
const MAX_JOB_PAGES = 40;

const SUPPORTED_PUBLISH_PLATFORMS = new Set<ProviderPlatform>(["facebook", "instagram"]);

function isSupportedPublishPlatform(platform: ProviderPlatform): platform is "facebook" | "instagram" {
    return SUPPORTED_PUBLISH_PLATFORMS.has(platform);
}

/**
 * Platforms the app sends itself. The worker leaves their scheduled content
 * completely alone: no job, not marked failed, no notification.
 */
const APP_SENT_PLATFORMS = new Set<string>(["linkedin", "pinterest"]);

function unsupportedPlatformMessage(platform: ProviderPlatform) {
    return `Unsupported publishing platform: ${platform}`;
}

/**
 * Content statuses a job may publish. Approval, the wizard and the tournament
 * "publish now" move a post to scheduled or queued before its job is armed,
 * and a post is left as publishing when a stuck job is recovered. Anything else
 * (a draft nobody approved, a post already posted, a failed post the owner has
 * not rescheduled) must never reach a provider, whatever armed its job.
 */
const PUBLISHABLE_CONTENT_STATUSES = new Set(["scheduled", "queued", "publishing"]);

export const CONTENT_NOT_PUBLISHABLE_CODE = "CONTENT_NOT_PUBLISHABLE";

/** Why this content must not be published, or null when it may be. */
export function unpublishableContentReason(content: Pick<ContentRow, "status" | "deleted_at">): string | null {
    if (content.deleted_at) {
        return "Not published: this post was deleted.";
    }
    if (PUBLISHABLE_CONTENT_STATUSES.has(content.status)) {
        return null;
    }
    switch (content.status) {
        case "draft":
            return "Not published: this post is still a draft. Approve it in the planner to schedule it.";
        case "posted":
            return "Not published again: this post has already been published.";
        case "failed":
            return "Not published: this post failed earlier. Reschedule it in the planner to try again.";
        default:
            return `Not published: this post is ${content.status}, not scheduled.`;
    }
}

function readEnv(name: string): string | undefined {
    const denoEnv = (globalThis as typeof globalThis & {
        Deno?: { env?: { get?: (key: string) => string | undefined } };
    }).Deno?.env;
    if (denoEnv?.get) {
        return denoEnv.get(name);
    }
    if (typeof process !== "undefined") {
        return process.env?.[name];
    }
    return undefined;
}

const BANNER_TIMEZONE = "Europe/London";
const META_GRAPH_VERSION = readEnv("META_GRAPH_VERSION") ?? "v24.0";
const META_GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`;

/** Query parameters whose values are credentials and must never be logged. */
const SECRET_QUERY_PARAM_PATTERN = /\b(access_token|refresh_token|token|signature|api_key|apikey)=[^&\s"'`)\]]+/gi;

/**
 * Strip credential-bearing query parameter values out of arbitrary text before
 * it is logged or persisted. Runtime fetch failures embed the full request URL
 * in their error message, so any error string derived from a token-bearing URL
 * has to pass through here first.
 */
export function redactUrlSecrets(value: string): string {
    return value.replace(SECRET_QUERY_PARAM_PATTERN, (match) => `${match.split("=")[0]}=[redacted]`);
}

/**
 * Account-level banner defaults used when posting_defaults has no row for the
 * account. Mirrors the SQL DEFAULTs declared in
 * supabase/migrations/20260507100000_banner_overlay_add_columns.sql so that a
 * missing row behaves the same as a freshly-created one.
 */
const DEFAULT_ACCOUNT_BANNERS: AccountBannerDefaults = {
    banners_enabled: true,
    banner_position: "right",
    banner_bg: "#a57626",
    banner_text_colour: "#FFFFFF",
};

interface BannerRenderEndpointConfig {
    url: string;
    secret: string;
}

/**
 * The booking prompt for an event story (getStoryBookingPrompt), or null.
 * Only a Facebook prompt names the brand's website, so only that case reads
 * link_in_bio_profiles. A failed read must not cost the story its slot: it is
 * logged and the generic Facebook text is used, which is still true because
 * the Page carries the paired post with the booking link.
 */
async function resolveStoryBookingPrompt(
    supabase: SupabaseClient,
    content: ContentRow,
): Promise<string | null> {
    const input = {
        platform: content.platform,
        placement: content.placement,
        campaignType: content.campaigns?.campaign_type ?? null,
        promptContext: content.prompt_context,
    };
    const withoutWebsite = getStoryBookingPrompt({ ...input, websiteUrl: null });
    if (withoutWebsite === null || content.platform !== "facebook") {
        return withoutWebsite;
    }

    const { data, error } = await supabase
        .from("link_in_bio_profiles")
        .select("website_url")
        .eq("account_id", content.account_id)
        .maybeSingle<{ website_url: string | null }>();
    if (error) {
        console.error("[publish-queue] brand website lookup failed; story uses the generic booking prompt", {
            contentId: content.id,
            code: error.code ?? null,
            message: error.message,
        });
        return withoutWebsite;
    }
    return getStoryBookingPrompt({ ...input, websiteUrl: data?.website_url ?? null });
}

/**
 * Resolve the banner config + label and (if enabled and a label is due) call
 * the Node-only Sharp render endpoint over HTTP, then upload the result.
 *
 * This worker runs in Deno, which cannot resolve Sharp or the `@/...` module
 * alias used in Node code, so the actual render lives behind a Next.js route
 * (POST /api/internal/render-banner) that this function authenticates against
 * with CRON_SECRET.
 *
 * Returns the storage path of the rendered banner uploaded under
 * `banners/{contentId}/{variantId}.jpg`, or null when no banner applies.
 * Throws on render failure with a `BANNER_RENDER_FAILED:` prefix — caller
 * marks the job failed without invoking any platform.
 */
async function resolveAndRenderBanner(params: {
    supabase: SupabaseClient;
    content: ContentRow;
    variant: VariantRow;
    resolveSourcePath: () => Promise<string | null>;
    mediaBucket: string;
    renderEndpoint: BannerRenderEndpointConfig;
}): Promise<string | null> {
    const { supabase, content, variant, resolveSourcePath, mediaBucket, renderEndpoint } = params;

    // Kill switch: set BANNER_OVERLAY_DISABLED=true on Supabase to bypass the
    // banner overlay entirely while keeping publishing healthy. The worker
    // uploads the source media untouched. See spec
    // docs/superpowers/specs/2026-05-08-banner-font-tofu-discovery.md.
    const disabled = readEnv("BANNER_OVERLAY_DISABLED");
    if (disabled && /^(1|true|yes|on)$/i.test(disabled.trim())) {
        console.info("[publish-queue] banner overlay disabled via BANNER_OVERLAY_DISABLED env var");
        return null;
    }

    // Fetch account-level posting defaults. A query error is fatal — we must
    // not silently publish without the requested banner. A missing row falls
    // back to DEFAULT_ACCOUNT_BANNERS, mirroring the NOT NULL DEFAULTs in
    // supabase/migrations/20260507100000_banner_overlay_add_columns.sql so
    // accounts that never customised their defaults still get banners.
    const { data: defaultsRow, error: defaultsErr } = await supabase
        .from("posting_defaults")
        .select("banners_enabled, banner_position, banner_bg, banner_text_colour")
        .eq("account_id", content.account_id)
        .maybeSingle<PostingDefaultsRow>();

    if (defaultsErr) {
        console.error("[publish-queue] failed to load banner settings", defaultsErr);
        throw new ReadError("the banner settings");
    }

    const accountDefaults: AccountBannerDefaults = defaultsRow
        ? {
            banners_enabled: defaultsRow.banners_enabled,
            banner_position: defaultsRow.banner_position,
            banner_bg: defaultsRow.banner_bg,
            banner_text_colour: defaultsRow.banner_text_colour,
        }
        : { ...DEFAULT_ACCOUNT_BANNERS };
    const postOverrides: PostBannerOverrides = {
        banner_enabled: variant.banner_enabled,
        banner_text_override: variant.banner_text_override,
        banner_position: variant.banner_position,
        banner_bg: variant.banner_bg,
        banner_text_colour: variant.banner_text_colour,
    };
    const config: ResolvedConfig = bannerConfigResolver(accountDefaults, postOverrides);

    if (!config.enabled) {
        return null;
    }

    // F3: a thrown error here must NOT be swallowed — silently publishing an
    // unbannered post when the user wanted a banner is a worse outcome than
    // failing the job. Rethrow as BANNER_RENDER_FAILED so handleFailure marks
    // the job failed without invoking any platform.
    let computedLabel: string | null = null;
    if (content.campaigns?.campaign_type) {
        try {
            const timing = extractCampaignTiming({
                campaign_type: content.campaigns.campaign_type,
                metadata: content.campaigns.metadata,
            });
            const referenceAt = content.scheduled_for
                ? DateTime.fromISO(content.scheduled_for, { zone: BANNER_TIMEZONE })
                : DateTime.now().setZone(BANNER_TIMEZONE);
            computedLabel = getProximityLabel({ referenceAt, campaignTiming: timing });
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            throw new Error(`BANNER_RENDER_FAILED: label computation failed: ${message}`);
        }
    }

    const overrideTrim = config.textOverride?.trim();
    const labelToShow = overrideTrim && overrideTrim.length > 0
        ? overrideTrim.toUpperCase()
        : computedLabel;

    if (!labelToShow || labelToShow.length === 0) {
        return null;
    }

    const sourceStoragePath = await resolveSourcePath();
    if (!sourceStoragePath) {
        // No image source available; banners only apply to image posts.
        return null;
    }

    if (!renderEndpoint.url || !renderEndpoint.secret) {
        throw new Error(
            "BANNER_RENDER_FAILED: render endpoint not configured (set BANNER_RENDER_URL or NEXT_PUBLIC_SITE_URL, and CRON_SECRET)",
        );
    }

    // Drawn only alongside the strip: an overlay switched off, or no label due,
    // has already returned above.
    const storyPrompt = await resolveStoryBookingPrompt(supabase, content);

    const { data: signedSourceList, error: signedSourceErr } = await supabase.storage
        .from(mediaBucket)
        .createSignedUrls([sourceStoragePath], 300);
    const signedSource = signedSourceList?.[0]?.signedUrl;
    if (signedSourceErr || !signedSource) {
        throw new Error(`BANNER_RENDER_FAILED: could not sign source media (${signedSourceErr?.message ?? "no url"})`);
    }

    let renderResp: Response;
    try {
        renderResp = await timedFetch(renderEndpoint.url, {
            method: "POST",
            headers: {
                authorization: `Bearer ${renderEndpoint.secret}`,
                "content-type": "application/json",
            },
            body: JSON.stringify({
                sourceMediaUrl: signedSource,
                config,
                label: labelToShow,
                storyPrompt,
            }),
        }, RENDER_TIMEOUT_MS);
    } catch (err) {
        // Left as it is, so the job is retried rather than failed.
        if (isTimeout(err)) throw err;
        const message = err instanceof Error ? err.message : "render endpoint unreachable";
        throw new Error(`BANNER_RENDER_FAILED: ${message}`);
    }

    if (!renderResp.ok) {
        const bodyText = await renderResp.text().catch(() => "");
        throw new Error(`BANNER_RENDER_FAILED: ${renderResp.status} ${bodyText}`);
    }

    const renderedArrayBuffer = await renderResp.arrayBuffer();
    const renderedBuffer = new Uint8Array(renderedArrayBuffer);

    const banneredPath = `banners/${content.id}/${variant.id}.jpg`;
    const { error: uploadErr } = await supabase.storage
        .from(mediaBucket)
        .upload(banneredPath, renderedBuffer, {
            contentType: "image/jpeg",
            upsert: true,
        });
    if (uploadErr) {
        throw new Error(`BANNER_RENDER_FAILED: upload failed (${uploadErr.message})`);
    }

    return banneredPath;
}

// Environment Configuration Interface
export interface PublishWorkerRetries {
    maxAttempts: number;
    backoffMinutes: number[];
    storyGraceMinutes: number;
    variantRetryDelaySeconds: number;
    maxVariantRetries: number;
}

export interface PublishWorkerConfig {
    supabaseUrl: string;
    serviceRoleKey: string;
    tokenVaultKey?: string;
    mediaBucket: string;
    mediaSignedUrlTtlSeconds: number;
    resendApiKey?: string;
    resendFrom?: string;
    alertEmail?: string;
    retries: PublishWorkerRetries;
    bannerRenderUrl?: string;
    bannerRenderSecret?: string;
}

interface ConnectionFailureAction {
    needsAction: boolean;
    retryable: boolean;
    reason?: string;
    probe?: "healthy" | "failed" | "skipped" | "inconclusive";
}

// Default config factory
export function createDefaultConfig(): PublishWorkerConfig {
    const parseBackoff = (value?: string | null) => {
        if (!value) return null;
        const parts = value
            .split(",")
            .map((part) => Number(part.trim()))
            .filter((minutes) => Number.isFinite(minutes) && minutes > 0);
        return parts.length ? parts : null;
    };

    const resolveMaxAttempts = (value?: string | null) => {
        if (!value) return 3;
        const parsed = Number(value);
        if (!Number.isFinite(parsed) || parsed < 1) return 3;
        return Math.floor(parsed);
    };

    const bannerRenderUrl = readEnv("BANNER_RENDER_URL")
        ?? (() => {
            const siteUrl = readEnv("NEXT_PUBLIC_SITE_URL");
            if (!siteUrl) return undefined;
            const trimmed = siteUrl.replace(/\/+$/, "");
            return `${trimmed}/api/internal/render-banner`;
        })();

    return {
        supabaseUrl: readEnv("NEXT_PUBLIC_SUPABASE_URL")!,
        serviceRoleKey: readEnv("SUPABASE_SERVICE_ROLE_KEY")!,
        tokenVaultKey: readEnv("TOKEN_VAULT_KEY"),
        mediaBucket: readEnv("MEDIA_BUCKET") ?? "media",
        mediaSignedUrlTtlSeconds: Number(readEnv("MEDIA_SIGNED_URL_TTL_SECONDS") ?? 3600),
        resendApiKey: readEnv("RESEND_API_KEY"),
        resendFrom: readEnv("RESEND_FROM"),
        alertEmail: readEnv("ALERT_EMAIL") ?? readEnv("OWNER_ALERT_EMAIL") ?? "peter@orangejelly.co.uk",
        retries: {
            maxAttempts: resolveMaxAttempts(readEnv("PUBLISH_MAX_ATTEMPTS")),
            backoffMinutes: parseBackoff(readEnv("PUBLISH_RETRY_MINUTES")) ?? [5, 15, 30],
            // Ten minutes from the planned time, so a short outage does not lose a story.
            storyGraceMinutes: Number(readEnv("STORY_GRACE_MINUTES") ?? 10),
            variantRetryDelaySeconds: Number(readEnv("VARIANT_RETRY_DELAY_SECONDS") ?? 45),
            maxVariantRetries: Number(readEnv("MAX_VARIANT_RETRIES") ?? 3),
        },
        bannerRenderUrl,
        bannerRenderSecret: readEnv("CRON_SECRET"),
    };
}

// Core Worker Class
export class PublishQueueWorker {
    private supabase: SupabaseClient;
    private config: PublishWorkerConfig;
    /** Accepted posts waiting to be written down again at the end of the run. */
    private unsaved: Array<{ jobId: string; content: ContentRow; response: ProviderPublishResult }> = [];

    constructor(config: PublishWorkerConfig, supabaseClient?: SupabaseClient) {
        this.config = config;
        this.supabase = supabaseClient ?? createClient(config.supabaseUrl, config.serviceRoleKey, {
            auth: { persistSession: false },
        });
    }

    /**
     * Deals with jobs a run left behind. One that had not yet reached the
     * publishing call is queued again, up to the attempt limit. Any other may
     * already be on the page, so it is never re-sent: the owner is asked.
     */
    async recoverStuckJobs(timeoutMinutes = STUCK_AFTER_MINUTES): Promise<string | void> {
        const cutoff = new Date(Date.now() - timeoutMinutes * 60 * 1000).toISOString();

        const { data, error } = await this.supabase
            .from("publish_jobs")
            .select("id, content_item_id, attempt, placement, provider_response, updated_at")
            .eq("status", "in_progress")
            .lt("updated_at", cutoff)
            .limit(50);

        if (error) {
            console.error("[publish-queue] failed to recover stuck jobs", error);
            return "Could not recover stuck jobs";
        }

        let failed = false;
        for (const job of (data ?? []) as StuckJobRow[]) {
            try {
                await this.recoverStuckJob(job);
            } catch (jobError) {
                console.error(`[publish-queue] failed to recover job ${job.id}`, jobError);
                failed = true;
            }
        }
        if (!(await this.settleUnfinished(cutoff)) || failed) {
            return "Could not recover stuck jobs";
        }
    }

    private async recoverStuckJob(job: StuckJobRow) {
        const nowIso = new Date().toISOString();

        // Only the claim marker proves nothing was sent. No marker proves nothing.
        if (sendStage(job.provider_response) !== "claimed") {
            const content = await this.loadContent(job.content_item_id);
            if (!content) {
                await this.markJobMissingContent(job.id, nowIso);
                return;
            }
            await this.markUnconfirmed(job.id, content, { detail: "The run stopped before recording a result" }, job.updated_at);
            return;
        }

        const spent = (job.attempt ?? 0) >= this.config.retries.maxAttempts;
        const message = spent
            ? `Sending stopped part way ${job.attempt} times, so this post was not sent.`
            : "Job recovered from stuck in_progress state";
        const { data, error } = await this.supabase
            .from("publish_jobs")
            .update({
                status: spent ? "failed" : "queued",
                last_error: message,
                next_attempt_at: spent ? null : nowIso,
                updated_at: nowIso,
            })
            .eq("id", job.id)
            .eq("status", "in_progress")
            // Only the claim that was read: a later run may have taken it since.
            .eq("updated_at", job.updated_at)
            .select("id, content_items(account_id, platform)");
        if (error) throw error;
        if (!data?.length) return;

        console.info(`[publish-queue] recovered stuck job ${job.id}`, { gaveUp: spent });
        await this.moveContent(job.content_item_id, ["publishing"], spent ? "failed" : "scheduled", nowIso);
        const item = [(data[0] as { content_items?: unknown }).content_items].flat()[0] as
            | { account_id?: string; platform?: string }
            | undefined;
        if (spent && item?.account_id) {
            await this.insertNotification(
                item.account_id,
                job.placement === "story" ? "story_publish_failed" : "publish_failed",
                `Posting to ${item.platform} failed`,
                { jobId: job.id, contentId: job.content_item_id, error: message },
            );
        }
    }

    /**
     * Finishes what an earlier run could not write down: a post Meta accepted
     * whose result was not saved, and a post left as "publishing" although its
     * job has ended.
     */
    private async settleUnfinished(cutoff: string): Promise<boolean> {
        const nowIso = new Date().toISOString();

        const { data: open, error: openError } = await this.supabase
            .from("publish_jobs")
            .select("id, content_item_id, account_id, provider_response, updated_at")
            .eq("error_code", UNCONFIRMED_ERROR_CODE)
            .in("status", ["uncertain", "failed"])
            .limit(50);
        if (openError) {
            console.error("[publish-queue] failed to load unconfirmed jobs", openError);
            return false;
        }
        for (const job of (open ?? []) as Array<StuckJobRow & { account_id: string | null }>) {
            const send = (job.provider_response as { send?: { externalId?: string; publishedAt?: string } } | null)?.send;
            if (!send?.externalId) {
                // An answer that stopped part way can leave the post waiting to
                // send. It goes back to "publishing", where the question is asked.
                if (Date.parse(job.updated_at) < Date.parse(cutoff)) {
                    await this.moveContent(job.content_item_id, ["scheduled", "queued"], "publishing", nowIso);
                }
                continue;
            }
            const saved = await this.markJobSucceeded(job.id, {
                externalId: send.externalId,
                publishedAt: send.publishedAt ?? nowIso,
            }, nowIso);
            if (!saved) continue;
            await this.markContentStatus(job.content_item_id, "posted", nowIso);
            if (job.account_id) await this.dismissUnconfirmedNotice(job.account_id, job.content_item_id, nowIso);
        }

        const { data: stale, error: staleError } = await this.supabase
            .from("content_items")
            .select("id")
            .eq("status", "publishing")
            .lt("updated_at", cutoff)
            .limit(50);
        if (staleError) {
            console.error("[publish-queue] failed to load unfinished posts", staleError);
            return false;
        }
        const ids = ((stale ?? []) as Array<{ id: string }>).map((row) => row.id);
        if (!ids.length) return true;

        const { data: jobs, error: jobsError } = await this.supabase
            .from("publish_jobs")
            .select("content_item_id, status, error_code")
            .in("content_item_id", ids);
        if (jobsError) {
            console.error("[publish-queue] failed to load jobs for unfinished posts", jobsError);
            return false;
        }
        const rows = (jobs ?? []) as Array<{ content_item_id: string; status: string; error_code: string | null }>;
        for (const id of ids) {
            const own = rows.filter((row) => row.content_item_id === id);
            const waiting = own.some((row) =>
                ["queued", "in_progress", "held", "uncertain"].includes(row.status) || row.error_code === UNCONFIRMED_ERROR_CODE
            );
            if (waiting || !own.length) continue;
            const posted = own.some((row) => row.status === "succeeded");
            await this.moveContent(id, ["publishing"], posted ? "posted" : "failed", nowIso);
        }
        return true;
    }

    /** The question has been answered for the owner, so it stops asking. */
    private async dismissUnconfirmedNotice(accountId: string, contentId: string, nowIso: string) {
        const { error } = await this.supabase
            .from("notifications")
            .update({ read_at: nowIso, dismissed_at: nowIso })
            .eq("account_id", accountId)
            .eq("category", "publish_unconfirmed")
            .filter("metadata->>contentId", "eq", contentId);
        if (error) {
            console.warn(`[publish-queue] could not dismiss the notice for content ${contentId}`, error);
        }
    }

    /**
     * Records that Meta may or may not have the post, so that it is not sent
     * again until the owner has said. Where the database does not allow the
     * `uncertain` status, the job is stored as failed with the same code.
     * A write that fails altogether leaves the job claimed, and the next
     * recovery comes back to it.
     */
    private async markUnconfirmed(
        jobId: string,
        content: ContentRow,
        reference: Record<string, unknown>,
        claimedAt?: string,
    ): Promise<boolean> {
        const nowIso = new Date().toISOString();
        const write = (status: "uncertain" | "failed") => {
            const update = this.supabase
                .from("publish_jobs")
                .update({
                    status,
                    account_id: content.account_id,
                    error_code: UNCONFIRMED_ERROR_CODE,
                    error_message: UNCONFIRMED_MESSAGE,
                    last_error: null,
                    next_attempt_at: null,
                    provider_response: { send: { ...reference, stage: "unconfirmed" } },
                    updated_at: nowIso,
                })
                .eq("id", jobId)
                .eq("status", "in_progress");
            return (claimedAt ? update.eq("updated_at", claimedAt) : update).select("id");
        };

        let { data, error } = await write("uncertain");
        // 23514: the status check constraint refused the value.
        if (error && (error as { code?: string }).code === "23514") {
            ({ data, error } = await write("failed"));
        }
        if (error) {
            console.error(`[publish-queue] failed to mark job ${jobId} unconfirmed`, error);
            return false;
        }
        // No row: the job has moved on, so there is nothing left to record.
        if (!data?.length) return true;

        console.error(`[publish-queue] could not confirm the send for job ${jobId}`, reference);
        // "publishing" keeps the post from being edited, deleted or sent again.
        await this.markContentStatus(content.id, "publishing", nowIso);
        await this.insertNotification(
            content.account_id,
            "publish_unconfirmed",
            `Did this post go out? We could not confirm a ${content.platform} ${content.placement}`,
            { jobId, contentId: content.id, platform: content.platform, placement: content.placement },
        );
        await this.sendEmailNotification(
            `Publish unconfirmed on ${content.platform} (${content.placement})`,
            `<p>We could not confirm whether content (${content.id}) reached <strong>${content.platform} ${content.placement}</strong>. It will not be sent again until the owner answers on the post.</p>`,
        );
        return true;
    }

    /** Moves a post on only while it is still in one of the expected states. */
    private async moveContent(contentId: string, from: ContentStatus[], to: ContentStatus, nowIso: string) {
        const { error } = await this.supabase
            .from("content_items")
            .update({ status: to, updated_at: nowIso })
            .eq("id", contentId)
            .in("status", from);
        if (error) {
            console.error(`[publish-queue] failed to update content ${contentId} status to ${to}`, error);
        }
    }

    async processDueJobs(source = "unknown"): Promise<PublishRunResult> {
        const startedAt = Date.now();
        // Only what is due by now is selected: nothing is sent before its planned time.
        const nowIso = new Date().toISOString();
        const warnings = [
            await this.recoverStuckJobs(),
            await this.ensureJobsForScheduledContent(nowIso, nowIso),
        ].filter((warning): warning is string => typeof warning === "string");

        const { data: jobs, error } = await this.supabase
            .from("publish_jobs")
            .select("id, content_item_id, variant_id, status, next_attempt_at, attempt, placement, account_id")
            .eq("status", "queued")
            .lte("next_attempt_at", nowIso)
            .order("next_attempt_at", { ascending: true })
            .limit(20);

        if (error) {
            console.error("[publish-queue] publish_jobs fetch failed", error);
            return { processed: 0, error };
        }

        if (!jobs?.length) {
            return this.finishRun(source, warnings, { processed: 0 });
        }

        const results = await this.sendInLanes(jobs as PublishJobRow[], startedAt + CLAIM_WINDOW_MS);
        await this.saveUnsavedResults();
        const processed = results.filter((result) => result.status === "processed").length;

        return this.finishRun(source, warnings, { processed, results });
    }

    /**
     * Brands send alongside each other, a few at a time; one brand's jobs go one
     * after another, in order. Nothing is claimed after `claimUntil`.
     */
    private async sendInLanes(jobs: PublishJobRow[], claimUntil: number): Promise<NonNullable<PublishRunResult["results"]>> {
        const lanes = new Map<string, PublishJobRow[]>();
        for (const job of jobs) {
            // Jobs with no brand id share a lane, so they never overlap.
            const brand = (job as { account_id?: string | null }).account_id ?? "";
            lanes.set(brand, [...(lanes.get(brand) ?? []), job]);
        }

        const waiting = [...lanes.values()];
        const results: NonNullable<PublishRunResult["results"]> = [];
        const sendNextLanes = async () => {
            for (let lane = waiting.shift(); lane; lane = waiting.shift()) {
                for (const job of lane) {
                    if (Date.now() > claimUntil) return;
                    try {
                        await this.handleJob(job);
                        results.push({ id: job.id, status: "processed" });
                    } catch (err) {
                        console.error(`[publish-queue] unexpected error handling job ${job.id}`, err);
                        results.push({ id: job.id, status: "error", error: err });
                    }
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(BRAND_POOL_SIZE, waiting.length) }, sendNextLanes));
        return results;
    }

    /** A post Meta accepted that could not be written down earlier in this run. */
    private async saveUnsavedResults() {
        for (const { jobId, content, response } of this.unsaved.splice(0)) {
            const nowIso = new Date().toISOString();
            if (await this.markJobSucceeded(jobId, response, nowIso)) {
                await this.markContentStatus(content.id, "posted", nowIso);
                continue;
            }
            if (await this.markUnconfirmed(jobId, content, unsavedReference(response))) continue;
            // Nothing could be written: the platform's id goes to the operator, or it is lost.
            console.error(`[publish-queue] post accepted but never recorded`, { jobId, externalId: response.externalId });
            await this.sendEmailNotification(
                `Posted but not recorded on ${content.platform} (${content.placement})`,
                `<p>${content.platform} accepted content (${content.id}) as ${response.externalId}, but job ${jobId} could not be updated. Do not send it again.</p>`,
            );
        }
    }

    /** The heartbeat means "a run succeeded", so it is written last and only for a clean run. */
    private async finishRun(source: string, warnings: string[], result: PublishRunResult): Promise<PublishRunResult> {
        if (warnings.length) {
            return { ...result, warnings };
        }
        await this.recordHeartbeat(source, new Date().toISOString());
        return result;
    }

    protected async recordHeartbeat(source: string, nowIso: string) {
        const { error } = await this.supabase
            .from("worker_heartbeats")
            .upsert(
                {
                    name: "publish-queue",
                    last_run_at: nowIso,
                    last_run_source: source,
                    updated_at: nowIso,
                },
                { onConflict: "name" },
            );

        if (error) {
            console.warn("[publish-queue] failed to record heartbeat", error);
        }
    }

    protected async ensureJobsForScheduledContent(windowIso: string, nowIso: string): Promise<string | void> {
        // Every due post is looked at, oldest first, a page at a time: ones that
        // already have a job (held ones stay for weeks) must not hide the rest.
        const due: ScheduledContentRow[] = [];
        const withoutJob: ScheduledContentRow[] = [];
        for (let page = 0; page < MAX_JOB_PAGES; page += 1) {
            const { data, error } = await this.supabase
                .from("content_items")
                .select("id, account_id, platform, scheduled_for, placement")
                .in("status", ["scheduled", "queued"])
                .is("deleted_at", null)
                .lte("scheduled_for", windowIso)
                // App-sent platforms are left out here.
                // A plain NOT IN would also drop rows with no platform, hence the or().
                .or(`platform.is.null,platform.not.in.(${[...APP_SENT_PLATFORMS].join(",")})`)
                .order("scheduled_for", { ascending: true })
                .order("id", { ascending: true })
                .range(page * JOB_PAGE_SIZE, (page + 1) * JOB_PAGE_SIZE - 1)
                .returns<ScheduledContentRow[]>();

            if (error) {
                console.error("[publish-queue] failed to load scheduled content", error);
                return "Could not load scheduled content";
            }
            const rows = (data ?? []) as ScheduledContentRow[];
            if (!rows.length) break;
            due.push(...rows);

            const supported = rows.filter((row) => isSupportedPublishPlatform(row.platform));
            if (supported.length) {
                const { data: jobs, error: jobsError } = await this.supabase
                    .from("publish_jobs")
                    .select("content_item_id")
                    .in("content_item_id", supported.map((row) => row.id));
                if (jobsError) {
                    console.error("[publish-queue] failed to load existing publish jobs", jobsError);
                    return "Could not load existing publish jobs";
                }
                const withJob = new Set(((jobs ?? []) as Array<{ content_item_id: string }>).map((job) => job.content_item_id));
                withoutJob.push(...supported.filter((row) => !withJob.has(row.id)));
            }
            if (rows.length < JOB_PAGE_SIZE) break;
            if (page === MAX_JOB_PAGES - 1) {
                console.warn(`[publish-queue] more than ${MAX_JOB_PAGES * JOB_PAGE_SIZE} due posts; the rest were not checked for jobs`);
            }
        }

        if (!due.length) {
            return;
        }

        const unsupportedContent = due.filter(
            (row: ScheduledContentRow) =>
                !isSupportedPublishPlatform(row.platform) && !APP_SENT_PLATFORMS.has(row.platform),
        );
        if (unsupportedContent.length) {
            await this.resolveUnsupportedScheduledContent(unsupportedContent, nowIso);
        }

        const missingContent = withoutJob;
        if (!missingContent.length) {
            return;
        }

        console.info(`[publish-queue] found ${missingContent.length} scheduled items missing jobs`, { ids: missingContent.map((content: ScheduledContentRow) => content.id) });

        const { data: variantRowsRaw, error: variantError } = await this.supabase
            .from("content_variants")
            .select("id, content_item_id, updated_at")
            .in("content_item_id", missingContent.map((row: ScheduledContentRow) => row.id))
            .order("updated_at", { ascending: false });

        if (variantError) {
            console.error("[publish-queue] failed to load variants for scheduled content", variantError);
            return "Could not load variants for scheduled content";
        }

        const variantRows = (variantRowsRaw ?? []) as Array<{ id: string; content_item_id: string; updated_at: string | null }>;

        // Group variants by content_item_id and pick the first (latest due to sort)
        const variantIdByContent = new Map<string, string>();
        for (const row of variantRows) {
            if (!variantIdByContent.has(row.content_item_id)) {
                variantIdByContent.set(row.content_item_id, row.id);
            }
        }

        const jobRows = missingContent
            .map((content: ScheduledContentRow) => {
                const variantId = variantIdByContent.get(content.id);
                if (!variantId) {
                    console.warn(`[publish-queue] missing variant for scheduled content ${content.id}`);
                    return null;
                }

                const row: NewPublishJobRow = {
                    account_id: content.account_id,
                    idempotency_key: `${content.id}:${content.platform}:${content.scheduled_for ?? nowIso}`,
                    content_item_id: content.id,
                    variant_id: variantId,
                    status: "queued",
                    next_attempt_at: content.scheduled_for ?? nowIso,
                    placement: content.placement ?? "feed",
                };
                return row;
            })
            .filter((row): row is NewPublishJobRow => row !== null);

        if (!jobRows.length) {
            return;
        }

        let inserted = jobRows.length;
        let { error: insertError } = await this.supabase
            .from("publish_jobs")
            .insert(jobRows);

        // 23505: another run has just made one of these jobs, which refuses the
        // whole batch. Add them one at a time and pass over the ones that exist.
        if (insertError && (insertError as { code?: string }).code === "23505") {
            insertError = null;
            inserted = 0;
            for (const row of jobRows) {
                const { error: rowError } = await this.supabase.from("publish_jobs").insert(row);
                if (!rowError) inserted += 1;
                else if ((rowError as { code?: string }).code !== "23505") insertError = rowError;
            }
        }

        if (insertError) {
            console.error("[publish-queue] failed to insert missing publish jobs", insertError);
            return "Could not create missing publish jobs";
        } else {
            console.info(`[publish-queue] inserted ${inserted} missing publish jobs`);
        }
    }

    // Exposed for testing
    async handleJob(job: PublishJobRow) {
        const now = new Date();
        const nowIso = now.toISOString();
        const currentAttempt = (job.attempt ?? 0) + 1;

        const claimed = await this.lockJob(job.id, currentAttempt, nowIso);
        if (!claimed) {
            return;
        }

        try {
            // The claimed row, not the earlier read: the post may have been changed since.
            await this.sendClaimedJob({ ...job, ...claimed }, currentAttempt, now);
        } catch (error) {
            if (!(error instanceof ReadError)) throw error;
            await this.retryAfterReadError(job, currentAttempt, now, error.message);
        }
    }

    /**
     * A read failed before anything was sent: queue the job again with backoff,
     * up to the attempt limit. The post's own state may be unknown here, so it
     * is only moved on from states a send put it in.
     */
    private async retryAfterReadError(job: PublishJobRow, attempt: number, now: Date, message: string) {
        const nowIso = now.toISOString();
        const spent = attempt >= this.config.retries.maxAttempts;
        const { error } = await this.supabase
            .from("publish_jobs")
            .update({
                status: spent ? "failed" : "queued",
                last_error: message,
                next_attempt_at: spent
                    ? null
                    // A story has only minutes, so it cannot wait out the usual backoff.
                    : new Date(now.getTime() + (job.placement === "story"
                        ? this.shortRetryDelayMs()
                        : this.getBackoffMinutes(attempt) * 60 * 1000)).toISOString(),
                updated_at: nowIso,
            })
            .eq("id", job.id)
            .eq("status", "in_progress");
        if (error) {
            // Left claimed with nothing sent: recovery queues it again.
            console.error(`[publish-queue] failed to requeue job ${job.id}`, error);
            return;
        }
        await this.moveContent(
            job.content_item_id,
            spent ? ["publishing", "scheduled", "queued"] : ["publishing"],
            spent ? "failed" : "scheduled",
            nowIso,
        );
    }

    private shortRetryDelayMs(): number {
        return Math.max(5, this.config.retries.variantRetryDelaySeconds) * 1000;
    }

    /**
     * The record that the post was about to be sent could not be written, so
     * Meta was not called. Tried again in seconds, so a story keeps its window.
     * False when the job could not be queued again.
     */
    private async retryUnrecordedSend(job: PublishJobRow, attempt: number, now: Date, message: string): Promise<boolean> {
        const nowIso = now.toISOString();
        const { data, error } = await this.supabase
            .from("publish_jobs")
            .update({
                status: "queued",
                last_error: message,
                next_attempt_at: new Date(now.getTime() + this.shortRetryDelayMs()).toISOString(),
                updated_at: nowIso,
            })
            .eq("id", job.id)
            .eq("status", "in_progress")
            .eq("attempt", attempt)
            .select("id");
        if (error || !data?.length) {
            // Left claimed with nothing sent: recovery queues it again.
            console.error(`[publish-queue] failed to requeue unsent job ${job.id}`, error);
            return false;
        }
        await this.moveContent(job.content_item_id, ["publishing"], "scheduled", nowIso);
        return true;
    }

    /**
     * A call that timed out before anything was published is tried again in
     * seconds, stories included. False when there is no attempt left or it was
     * not a time-out, so the caller handles it as any other failure.
     */
    private async retriedAfterTimeout(job: PublishJobRow, attempt: number, now: Date, error: unknown): Promise<boolean> {
        if (!isTimeout(error) || attempt >= this.config.retries.maxAttempts) return false;
        return this.retryUnrecordedSend(job, attempt, now, this.extractErrorMessage(error));
    }

    private async sendClaimedJob(job: PublishJobRow, currentAttempt: number, now: Date) {
        const nowIso = now.toISOString();
        const content = await this.loadContent(job.content_item_id);
        if (!content) {
            await this.markJobMissingContent(job.id, nowIso);
            return;
        }

        const refusal = unpublishableContentReason(content);
        if (refusal) {
            await this.refuseJob(job, content, refusal, nowIso);
            return;
        }

        if (!isSupportedPublishPlatform(content.platform)) {
            await this.resolveUnsupportedPlatformJob(job.id, content, nowIso);
            return;
        }

        // Billing hold (spec §4.2): before any provider call, a brand that may not
        // publish has the job held (schedule kept, visible, never picked up again
        // until released or rescheduled).
        const holdState = await this.checkPublishHold(content.account_id, now);
        if (holdState) {
            await this.holdJob(job, content.account_id, holdState, nowIso);
            return;
        }

        // Measured from the post's planned time, which an owner's "send it now" moves,
        // not from the job's: a retry or a release from hold moves only the job.
        const lateMs = content.scheduled_for ? now.getTime() - Date.parse(content.scheduled_for) : Number.NaN;
        const isStory = content.placement === "story";
        if (lateMs > (isStory ? this.config.retries.storyGraceMinutes * 60 * 1000 : LATE_LIMIT_MS)) {
            await this.handleFailure({
                jobId: job.id,
                content,
                attempt: currentAttempt,
                now,
                message: isStory ? "Story missed its scheduled window" : TOO_LATE_MESSAGE,
                retryable: false,
            });
            return;
        }

        await this.logDbContext('before_variant_fetch', job.id, currentAttempt);

        const variant = await this.loadVariant(job.variant_id);

        if (!variant) {
            if (currentAttempt <= this.config.retries.maxVariantRetries) {
                await this.scheduleVariantRetry({ job, content, attempt: currentAttempt, now });
                return;
            }

            await this.handleFailure({
                jobId: job.id,
                content,
                attempt: currentAttempt,
                now,
                message: "Variant not found",
                retryable: false,
            });
            return;
        }

        if (variant.content_item_id !== content.id) {
            console.warn(`[publish-queue] variant/content mismatch for job ${job.id}`, {
                variantContentId: variant.content_item_id,
                contentId: content.id,
            });
        }

        const rawCopy = variant.body?.trim() ?? "";
        const requiresCopy = content.placement !== "story";
        if (requiresCopy && !rawCopy) {
            await this.handleFailure({
                jobId: job.id,
                content,
                attempt: currentAttempt,
                now,
                message: "Content copy missing",
                retryable: false,
            });
            return;
        }

        const copy = content.placement === "story" ? "" : rawCopy;

        const connection = await this.loadConnection(content.account_id, content.platform);
        if (!connection) {
            await this.handleFailure({
                jobId: job.id,
                content,
                attempt: currentAttempt,
                now,
                message: `No connection configured for ${content.platform}`,
                retryable: false,
            });
            return;
        }

        const usable = this.isConnectionUsable(connection, now);
        if (!usable.valid) {
            await this.forceConnectionNeedsAction(connection, content.account_id, usable.reason ?? "Connection unavailable", nowIso);
            await this.handleFailure({
                jobId: job.id,
                content,
                attempt: currentAttempt,
                now,
                message: usable.reason ?? "Connection not ready",
                retryable: false,
            });
            return;
        }

        const metadataResult = resolveConnectionMetadata(connection.provider, connection.metadata ?? null);
        if (!metadataResult.ok) {
            await this.forceConnectionNeedsAction(connection, content.account_id, metadataResult.error, nowIso);
            await this.handleFailure({
                jobId: job.id,
                content,
                attempt: currentAttempt,
                now,
                message: metadataResult.error,
                retryable: false,
            });
            await this.sendEmailNotification(
                `Action needed: ${connection.provider} metadata missing`,
                `<p>We could not publish <strong>${connection.provider}</strong> content because required metadata is missing.</p><p>${metadataResult.error}</p>`
            );
            return;
        }

        await this.markContentStatus(content.id, "publishing", nowIso);

        // Banner preflight render. Must complete before any platform call —
        // a render failure marks the job failed and never invokes a provider.
        let banneredPath: string | null = null;
        try {
            banneredPath = await this.renderBannerPreflight(content, variant);
        } catch (bannerError) {
            if (bannerError instanceof ReadError) throw bannerError;
            if (await this.retriedAfterTimeout(job, currentAttempt, now, bannerError)) return;
            const message = bannerError instanceof Error
                ? bannerError.message
                : `BANNER_RENDER_FAILED: ${this.extractErrorMessage(bannerError)}`;
            console.error(`[publish-queue] banner preflight failed for ${content.id}`, bannerError);
            await this.handleFailure({
                jobId: job.id,
                content,
                attempt: currentAttempt,
                now,
                message: message.startsWith("BANNER_RENDER_FAILED")
                    ? message
                    : `BANNER_RENDER_FAILED: ${message}`,
                retryable: false,
            });
            return;
        }

        let media: ProviderMedia[] = [];
        try {
            media = await this.loadMedia(content.account_id, variant.media_ids ?? [], content.placement, banneredPath);
        } catch (mediaError) {
            if (mediaError instanceof ReadError) throw mediaError;
            const message = this.extractErrorMessage(mediaError);
            console.error(`[publish-queue] failed to load media for ${content.id}`, mediaError);
            await this.handleFailure({
                jobId: job.id,
                content,
                attempt: currentAttempt,
                now,
                message,
                retryable: false,
            });
            return;
        }

        const locationPageId = await this.loadLocationPageId(content);
        const request: ProviderPublishRequest = {
            payload: {
                body: copy,
                media,
                scheduledFor: content.scheduled_for,
                campaignName: content.campaigns?.name ?? null,
                promptContext: content.prompt_context,
                previewData: variant.preview_data,
                placement: content.placement,
                locationPageId,
            },
            auth: {
                connectionId: connection.id,
                accessToken: connection.access_token!,
                refreshToken: connection.refresh_token,
                expiresAt: connection.token_expires_at ?? connection.expires_at,
            },
            accountId: content.account_id,
            contentId: content.id,
            attempt: currentAttempt,
            connectionMetadata: metadataResult.metadata,
            placement: content.placement,
        };

        const screeningIssue = await legacyTournamentContentIssue(this.supabase, content.account_id, content.prompt_context);
        if (screeningIssue) {
            await this.handleFailure({ jobId: job.id, content, attempt: currentAttempt, now, message: screeningIssue, retryable: false });
            return;
        }

        // Set once the call that can create a post is about to be made.
        let publishing: Record<string, unknown> | null = null;
        let notRecorded = false;
        request.beforePublish = async (reference) => {
            try {
                await this.markPublishing(job.id, reference);
            } catch (error) {
                notRecorded = true;
                throw error;
            }
            publishing = reference;
        };

        let providerResponse: ProviderPublishResult | null = null;
        try {
            providerResponse = await this.publishByPlatform(content.platform, request);
        } catch (error) {
            const message = this.extractErrorMessage(error);
            const graphError = getMetaGraphErrorDetails(error);
            const derivativeMissing = message.includes('Story derivative not available');
            const mediaId = error && typeof error === "object" && "mediaId" in error
                ? (error as { mediaId?: string }).mediaId
                : undefined;

            console.error(`[publish-queue] provider publish failed for ${content.id}`, {
                message,
                graphError: compactMetaGraphError(graphError),
            });

            // Nothing was published, so a time-out is safe to try again.
            if (!publishing && !notRecorded && await this.retriedAfterTimeout(job, currentAttempt, now, error)) return;

            if (notRecorded && currentAttempt < this.config.retries.maxAttempts) {
                await this.retryUnrecordedSend(job, currentAttempt, now, message);
                return;
            }

            if (publishing && !isProvablyRefused(graphError)) {
                await this.markUnconfirmed(job.id, content, {
                    ...(publishing as Record<string, unknown>),
                    detail: redactUrlSecrets(message),
                });
                return;
            }

            const connectionAction = await this.resolveConnectionActionForFailure({
                content,
                request,
                message,
                graphError,
                nowIso,
            });
            const retryableInstagramStoryPublishError = this.isRetryableInstagramStoryPublishError(content, message, graphError, connectionAction);

            if (derivativeMissing) {
                if (currentAttempt <= this.config.retries.maxVariantRetries) {
                    await this.scheduleDerivativeRetry({
                        job,
                        content,
                        attempt: currentAttempt,
                        now,
                        message,
                        mediaId,
                    });
                    return;
                }

                await this.handleFailure({
                    jobId: job.id,
                    content,
                    attempt: currentAttempt,
                    now,
                    message,
                    retryable: false,
                    graphError,
                });

                await this.sendEmailNotification(
                    `Publish failed on ${content.platform} (${content.placement})`,
                    `<p>We attempted to publish content (${content.id}) to <strong>${content.platform} ${content.placement}</strong> but it failed.</p><p><strong>Error:</strong> ${message}</p>`
                );
                return;
            }

            if (retryableInstagramStoryPublishError && currentAttempt <= this.config.retries.maxVariantRetries) {
                await this.scheduleStoryPublishRetry({
                    job,
                    content,
                    attempt: currentAttempt,
                    now,
                    message,
                    graphError,
                });
                return;
            }

            await this.handleFailure({
                jobId: job.id,
                content,
                attempt: currentAttempt,
                now,
                message,
                retryable: !connectionAction.needsAction && (connectionAction.retryable ?? true),
                graphError,
            });

            await this.sendEmailNotification(
                `Publish failed on ${content.platform} (${content.placement})`,
                `<p>We attempted to publish content (${content.id}) to <strong>${content.platform} ${content.placement}</strong> but it failed.</p><p><strong>Error:</strong> ${message}</p>`
            );

            if (connectionAction.needsAction) {
                await this.forceConnectionNeedsAction(connection, content.account_id, connectionAction.reason ?? message, nowIso);
            }
        }
        if (!providerResponse) return;

        // The post is out. Whatever happens now, it must not be sent again.
        for (let write = 1; write <= RESULT_WRITE_ATTEMPTS; write += 1) {
            if (await this.markJobSucceeded(job.id, providerResponse, nowIso)) {
                await this.markContentStatus(content.id, "posted", nowIso);
                return;
            }
            if (write < RESULT_WRITE_ATTEMPTS) {
                await new Promise((resolve) => setTimeout(resolve, RESULT_WRITE_PAUSE_MS));
            }
        }
        if (!(await this.markUnconfirmed(job.id, content, unsavedReference(providerResponse)))) {
            this.unsaved.push({ jobId: job.id, content, response: providerResponse });
        }
    }

    private async markPublishing(jobId: string, reference: Record<string, unknown>) {
        const { data, error } = await this.supabase
            .from("publish_jobs")
            .update({
                provider_response: { send: { ...reference, stage: "publishing" } },
                updated_at: new Date().toISOString(),
            })
            .eq("id", jobId)
            .eq("status", "in_progress")
            .select("id");
        if (error || !data?.length) {
            throw new Error("Could not record that the post was about to be sent");
        }
    }

    // --- Helpers ---

    /**
     * The location an Instagram feed post is tagged with (B5, tasks/SPEC-instagram-location-tag.md):
     * the Facebook Page saved as "Facebook Page ID" in Settings, which must have location data.
     * Optional, so a failed read publishes without it rather than holding the post.
     * NOTE: overridden in tests whose database mocks are ordered.
     */
    protected async loadLocationPageId(content: ContentRow): Promise<string | null> {
        if (content.platform !== "instagram" || content.placement !== "feed") {
            return null;
        }
        try {
            const { data, error } = await this.supabase
                .from("posting_defaults")
                .select("facebook_location_id")
                .eq("account_id", content.account_id)
                .maybeSingle();
            if (error) {
                throw new Error(error.message);
            }
            const pageId = typeof data?.facebook_location_id === "string" ? data.facebook_location_id.trim() : "";
            return pageId || null;
        } catch (error) {
            console.warn("[publish-queue] location tag unavailable; publishing without it", {
                contentId: content.id,
                message: this.extractErrorMessage(error),
            });
            return null;
        }
    }

    // NOTE: This can be overridden in tests
    protected async publishByPlatform(platform: ProviderPlatform, request: ProviderPublishRequest): Promise<ProviderPublishResult> {
        switch (platform) {
            case "facebook":
                return publishToFacebook(request);
            case "instagram":
                return publishToInstagram(request);
            default:
                throw new Error(`Unsupported platform ${platform}`);
        }
    }

    private async sendEmailNotification(subject: string, html: string) {
        if (!this.config.resendApiKey || !this.config.resendFrom || !this.config.alertEmail) {
            return;
        }

        // An alert that cannot be sent must not undo the step that raised it.
        try {
            const response = await timedFetch("https://api.resend.com/emails", {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${this.config.resendApiKey}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    from: this.config.resendFrom,
                    to: [this.config.alertEmail],
                    subject,
                    html,
                }),
            }, EMAIL_TIMEOUT_MS);

            if (!response.ok) {
                console.error("[publish-queue] failed to send email", await response.text());
            }
        } catch (error) {
            console.error("[publish-queue] failed to send email", this.extractErrorMessage(error));
        }
    }

    private isConnectionUsable(connection: ConnectionRow, now: Date) {
        if (connection.status === "needs_action") {
            return { valid: false, reason: `${connection.display_name ?? connection.provider} needs attention` };
        }
        if (!connection.access_token) {
            return { valid: false, reason: connection.token_load_error ?? "Access token missing" };
        }
        const effectiveExpiry = connection.token_expires_at ?? connection.expires_at;
        if (effectiveExpiry) {
            const expiry = new Date(effectiveExpiry);
            if (Number.isFinite(expiry.getTime()) && expiry.getTime() <= now.getTime()) {
                return { valid: false, reason: "Access token expired" };
            }
        }
        return { valid: true as const };
    }

    private async resolveConnectionActionForFailure({
        content,
        request,
        message,
        graphError,
        nowIso,
    }: {
        content: ContentRow;
        request: ProviderPublishRequest;
        message: string;
        graphError: MetaGraphErrorDetails | null;
        nowIso: string;
    }): Promise<ConnectionFailureAction> {
        if (isExplicitMetaConnectionFailure(graphError)) {
            return {
                needsAction: true,
                retryable: false,
                reason: message,
                probe: "skipped",
            };
        }

        if (
            content.platform !== "instagram" ||
            !isAmbiguousMetaAuthorizationFailure(graphError, message)
        ) {
            return {
                needsAction: false,
                retryable: isRetryableMetaGraphFailure(graphError) || !graphError,
                probe: "skipped",
            };
        }

        const probe = await this.probeInstagramConnectionHealth(request);
        if (probe.healthy) {
            console.info("[publish-queue] instagram connection probe passed after ambiguous Meta failure", {
                contentId: content.id,
                graphError: compactMetaGraphError(graphError),
            });
            return {
                needsAction: false,
                retryable: true,
                probe: "healthy",
            };
        }

        console.warn("[publish-queue] instagram connection probe failed after ambiguous Meta failure", {
            contentId: content.id,
            reason: probe.reason,
            graphError: compactMetaGraphError(probe.graphError ?? graphError),
            nowIso,
        });

        return {
            needsAction: Boolean(probe.needsAction),
            retryable: !probe.needsAction,
            reason: probe.reason ?? message,
            probe: probe.needsAction ? "failed" : "inconclusive",
        };
    }

    private async probeInstagramConnectionHealth(request: ProviderPublishRequest): Promise<{
        healthy: boolean;
        needsAction: boolean;
        reason?: string;
        graphError?: MetaGraphErrorDetails | null;
    }> {
        const igBusinessId = typeof request.connectionMetadata?.igBusinessId === "string"
            ? request.connectionMetadata.igBusinessId
            : "";
        if (!igBusinessId || !request.auth.accessToken) {
            return {
                healthy: false,
                needsAction: true,
                reason: "Instagram connection metadata or access token missing",
            };
        }

        const objectProbe = await this.probeMetaGraphEndpoint(
            `${META_GRAPH_BASE}/${igBusinessId}?fields=id,username&access_token=${encodeURIComponent(request.auth.accessToken)}`,
            "instagram_connection_object_probe",
        );
        if (!objectProbe.ok) {
            return objectProbe;
        }

        const publishingLimitProbe = await this.probeMetaGraphEndpoint(
            `${META_GRAPH_BASE}/${igBusinessId}/content_publishing_limit?fields=config,quota_usage&access_token=${encodeURIComponent(request.auth.accessToken)}`,
            "instagram_content_publishing_limit_probe",
        );
        if (!publishingLimitProbe.ok) {
            return publishingLimitProbe;
        }

        return { healthy: true, needsAction: false };
    }

    private async probeMetaGraphEndpoint(url: string, phase: string): Promise<{
        ok: boolean;
        healthy: false;
        needsAction: boolean;
        reason?: string;
        graphError?: MetaGraphErrorDetails | null;
    }> {
        try {
            const response = await timedFetch(url, {}, PROBE_TIMEOUT_MS);
            const payload = await response.json().catch(() => null);
            if (response.ok) {
                return { ok: true, healthy: false, needsAction: false };
            }

            const probeError = new MetaGraphApiError(response.status, payload, phase);
            const graphError = probeError.graph;
            return {
                ok: false,
                healthy: false,
                needsAction: isExplicitMetaConnectionFailure(graphError),
                reason: probeError.message,
                graphError,
            };
        } catch (error) {
            const reason = error instanceof Error ? error.message : this.extractErrorMessage(error);
            // Deno embeds the full request URL in network-level fetch errors, and the
            // probe URL carries the access token as a query parameter. Redact before
            // this reason is logged or written to publish_jobs.last_error.
            return {
                ok: false,
                healthy: false,
                needsAction: false,
                reason: `Instagram connection probe inconclusive: ${redactUrlSecrets(reason)}`,
            };
        }
    }

    private getBackoffMinutes(attempt: number) {
        const index = Math.min(Math.max(attempt - 1, 0), this.config.retries.backoffMinutes.length - 1);
        return this.config.retries.backoffMinutes[index];
    }

    /** One conditional update: a run that does not get the row back does nothing. */
    private async lockJob(jobId: string, attempt: number, nowIso: string) {
        const { data, error } = await this.supabase
            .from("publish_jobs")
            .update({ status: "in_progress", attempt, updated_at: nowIso, provider_response: { send: { stage: "claimed" } } })
            .eq("id", jobId)
            .eq("status", "queued")
            .lte("next_attempt_at", nowIso)
            .select("id, content_item_id, variant_id, placement")
            .maybeSingle(); // Use maybeSingle to handle race conditions where job is already locked

        if (error) {
            console.error(`[publish-queue] failed to lock job ${jobId}`, error);
            return null;
        }
        return (data ?? null) as Partial<PublishJobRow> | null;
    }

    private async loadContent(contentItemId: string): Promise<ContentRow | null> {
        const { data, error } = await this.supabase
            .from("content_items")
            .select("id, account_id, status, deleted_at, platform, placement, scheduled_for, prompt_context, campaigns(name, campaign_type, metadata)")
            .eq("id", contentItemId)
            .maybeSingle<ContentRow>();

        if (error) {
            console.error(`[publish-queue] failed to load content item ${contentItemId}`, error);
            throw new ReadError("the post");
        }
        return data ?? null;
    }

    private async loadVariant(variantId: string): Promise<VariantRow | null> {
        const { data, error } = await this.supabase
            .from('content_variants')
            .select('id, content_item_id, body, media_ids, preview_data, banner_enabled, banner_text_override, banner_position, banner_bg, banner_text_colour')
            .eq('id', variantId)
            .maybeSingle<VariantRow>();

        if (error) {
            console.error(`[publish-queue] failed to load variant ${variantId}`, error);
            throw new ReadError("the post's wording");
        }
        return data ?? null;
    }

    private async loadConnection(accountId: string, platform: ProviderPlatform) {
        const { data, error } = await this.supabase
            .from("social_connections")
            .select("id, provider, status, access_token, refresh_token, token_expires_at, expires_at, display_name, metadata")
            .eq("account_id", accountId)
            .eq("provider", platform)
            .maybeSingle<ConnectionRow>();

        if (error) {
            console.error(`[publish-queue] failed to load connection`, error);
            throw new ReadError("the connection");
        }
        if (!data) return null;

        if (data.access_token) {
            return data;
        }

        const accessToken = await this.loadVaultToken(data.id, "access");
        return {
            ...data,
            access_token: accessToken.token,
            token_load_error: accessToken.error ?? null,
        };
    }

    private async loadVaultToken(connectionId: string, tokenType: "access" | "refresh") {
        const { data, error } = await this.supabase
            .from("token_vault")
            .select("ciphertext, iv, tag, key_version")
            .eq("social_connection_id", connectionId)
            .eq("token_type", tokenType)
            .maybeSingle<{
                ciphertext: string;
                iv: string;
                tag: string;
                key_version: number;
            }>();

        if (error) {
            console.error(`[publish-queue] failed to load ${tokenType} token from vault`, error);
            return { token: null, error: `Failed to load ${tokenType} token from token vault` };
        }
        if (!data) return { token: null, error: null };
        if (!this.config.tokenVaultKey) {
            console.error("[publish-queue] token vault row found but TOKEN_VAULT_KEY is not configured");
            return { token: null, error: "Token vault key missing in publish worker environment" };
        }

        try {
            return { token: await decryptVaultToken(data, this.config.tokenVaultKey), error: null };
        } catch (error) {
            console.error(`[publish-queue] failed to decrypt ${tokenType} token`, error);
            return { token: null, error: `Failed to decrypt ${tokenType} token from token vault` };
        }
    }

    private normaliseStoragePath(path: string) {
        if (path.startsWith(`${this.config.mediaBucket}/`)) {
            return path.slice(this.config.mediaBucket.length + 1);
        }
        return path;
    }

    private async renderBannerPreflight(content: ContentRow, variant: VariantRow): Promise<string | null> {
        return resolveAndRenderBanner({
            supabase: this.supabase,
            content,
            variant,
            resolveSourcePath: () => this.resolveSourceMediaPath(content.account_id, variant.media_ids ?? [], content.placement),
            mediaBucket: this.config.mediaBucket,
            renderEndpoint: {
                url: this.config.bannerRenderUrl ?? "",
                secret: this.config.bannerRenderSecret ?? "",
            },
        });
    }

    private async resolveSourceMediaPath(accountId: string, mediaIds: string[], placement: ProviderPlacement) {
        const mediaId = mediaIds[0];
        if (!mediaId) return null;

        const { data, error } = await this.supabase
            .from("media_assets")
            .select("id, storage_path, media_type, derived_variants")
            .eq("id", mediaId)
            .eq("account_id", accountId)
            .maybeSingle<Pick<MediaRow, "id" | "storage_path" | "media_type" | "derived_variants">>();

        if (error) {
            console.error("[publish-queue] failed to resolve source media", error);
            throw new ReadError("the image");
        }

        if (!data) return null;

        let sourcePath = data.storage_path;
        if (placement === "story") {
            if (data.media_type !== "image") return null;
            const storyPath = data.derived_variants?.story;
            if (typeof storyPath !== "string" || !storyPath.length) return null;
            sourcePath = storyPath;
        }

        return this.normaliseStoragePath(sourcePath);
    }

    private async loadMedia(accountId: string, mediaIds: string[], placement: ProviderPlacement, banneredMediaPath?: string | null) {
        if (!mediaIds.length) return [];

        const { data, error } = await this.supabase
            .from("media_assets")
            .select("id, storage_path, media_type, mime_type, derived_variants, processed_status")
            .eq("account_id", accountId)
            .in("id", mediaIds)
            .returns<MediaRow[]>();

        if (error) {
            console.error("[publish-queue] failed to fetch media assets", error);
            throw new ReadError("the image");
        }

        const mediaRows = data ?? [];
        if (!mediaRows.length) {
            throw new Error("Media assets not found");
        }

        if (placement === "story" && mediaRows.length !== 1) {
            throw new Error("Stories require exactly one image asset");
        }

        const pathByMedia = new Map<string, string>();
        for (const row of mediaRows) {
            let targetPath = this.normaliseStoragePath(row.storage_path);

            if (placement === "story") {
                if (row.media_type !== "image") {
                    throw new Error("Stories support images only");
                }
                // resolveDerivedPath logic inline
                const vars = row.derived_variants as Record<string, unknown> | null;
                const storyVariant = (vars?.story && typeof vars.story === "string") ? vars.story : null;

                if (!storyVariant) {
                    const derivativeError: Error & { mediaId?: string; code?: string } = new Error("Story derivative not available for selected media");
                    derivativeError.mediaId = row.id;
                    derivativeError.code = "STORY_DERIVATIVE_MISSING";
                    throw derivativeError;
                }

                targetPath = storyVariant;
                targetPath = this.normaliseStoragePath(targetPath);
            }

            pathByMedia.set(row.id, targetPath);
        }

        // Override first media item's path with pre-rendered banner image if provided
        if (banneredMediaPath && mediaRows.length > 0) {
            const bannerPath = this.normaliseStoragePath(banneredMediaPath);
            pathByMedia.set(mediaRows[0].id, bannerPath);
        }

        const uniquePaths = Array.from(new Set(pathByMedia.values()));
        const { data: signed, error: signedError } = await this.supabase.storage
            .from(this.config.mediaBucket)
            .createSignedUrls(uniquePaths, this.config.mediaSignedUrlTtlSeconds);

        if (signedError) {
            console.error("[publish-queue] failed to create signed URLs", signedError);
            throw new ReadError("the image");
        }

        const urlMap = new Map<string, string>();
        for (const entry of signed ?? []) {
            if (entry.error || !entry.signedUrl || !entry.path) {
                // Log the path and failure only. The entry can carry a signed URL
                // whose ?token= grants read access to the media object.
                console.error("[publish-queue] missing signed URL", {
                    path: entry.path ?? null,
                    error: entry.error ?? null,
                });
                continue;
            }
            urlMap.set(entry.path, entry.signedUrl);
        }

        return mediaRows.map<ProviderMedia>((row: MediaRow) => {
            const normalisedPath = pathByMedia.get(row.id);
            if (!normalisedPath) throw new Error(`Path missing for media asset ${row.id}`);

            const signedUrl = urlMap.get(normalisedPath);
            if (!signedUrl) throw new Error(`Signed URL missing for media asset ${row.id}`);

            return {
                id: row.id,
                url: signedUrl,
                mediaType: row.media_type,
                mimeType: row.mime_type,
            };
        });
    }

    private async logDbContext(label: string, jobId: string, attempt: number) {
        try {
            const { data, error } = await this.supabase.rpc('inspect_worker_db_context');
            if (error) throw error;
            const contextRow = Array.isArray(data) ? data[0] : data;
            if (contextRow) {
                console.info('[publish-queue] db-context', { label, jobId, attempt, ...contextRow });
            }
        } catch (contextError) {
            console.warn(`[publish-queue] failed to capture db context for job ${jobId}`, contextError);
        }
    }

    private async scheduleVariantRetry({
        job,
        content,
        attempt,
        now,
    }: {
        job: PublishJobRow;
        content: ContentRow;
        attempt: number;
        now: Date;
    }) {
        const nowIso = now.toISOString();
        const delayMs = Math.max(5, this.config.retries.variantRetryDelaySeconds) * 1000;
        const nextAttemptAt = new Date(now.getTime() + delayMs).toISOString();

        const deferMessage = 'Awaiting content variant availability';

        const { error: jobError } = await this.supabase
            .from('publish_jobs')
            .update({
                status: 'queued',
                last_error: deferMessage,
                next_attempt_at: nextAttemptAt,
                updated_at: nowIso,
            })
            .eq('id', job.id);

        if (jobError) {
            console.error(`[publish-queue] failed to defer job ${job.id} for variant retry`, jobError);
        }

        await this.markContentStatus(content.id, 'scheduled', nowIso);
        await this.logDbContext('variant_retry_scheduled', job.id, attempt);

        const retryCategory = content.placement === 'story' ? 'story_publish_retry' : 'publish_retry';
        await this.insertNotification(
            content.account_id,
            retryCategory,
            `Waiting for ${content.platform} ${content.placement} to become available`,
            {
                jobId: job.id,
                attempt,
                nextAttemptAt,
                contentId: content.id,
                platform: content.platform,
                placement: content.placement,
            },
        );
    }

    private async scheduleDerivativeRetry({
        job,
        content,
        attempt,
        now,
        message,
        mediaId,
    }: {
        job: PublishJobRow;
        content: ContentRow;
        attempt: number;
        now: Date;
        message: string;
        mediaId?: string;
    }) {
        const nowIso = now.toISOString();
        const delayMs = Math.max(5, this.config.retries.variantRetryDelaySeconds) * 1000;
        const nextAttemptAt = new Date(now.getTime() + delayMs).toISOString();

        const deferMessage = mediaId
            ? `Awaiting story derivative for media ${mediaId}`
            : "Awaiting story derivative availability";

        const { error: jobError } = await this.supabase
            .from("publish_jobs")
            .update({
                status: "queued",
                last_error: message,
                next_attempt_at: nextAttemptAt,
                updated_at: nowIso,
            })
            .eq("id", job.id);

        if (jobError) {
            console.error(`[publish-queue] failed to defer job ${job.id} for derivative retry`, jobError);
        }

        await this.markContentStatus(content.id, "scheduled", nowIso);
        await this.logDbContext("derivative_retry_scheduled", job.id, attempt);

        const retryCategory = content.placement === "story" ? "story_publish_retry" : "publish_retry";
        await this.insertNotification(
            content.account_id,
            retryCategory,
            deferMessage,
            {
                jobId: job.id,
                attempt,
                nextAttemptAt,
                contentId: content.id,
                platform: content.platform,
                placement: content.placement,
                mediaId,
                error: message,
            },
        );
    }

    private isRetryableInstagramStoryPublishError(
        content: ContentRow,
        message: string,
        graphError?: MetaGraphErrorDetails | null,
        connectionAction?: ConnectionFailureAction,
    ) {
        if (content.platform !== "instagram" || content.placement !== "story") {
            return false;
        }

        if (connectionAction?.needsAction) {
            return false;
        }

        return (
            /media id is not available/i.test(message) ||
            /\(code\s*9007\)/i.test(message) ||
            isRetryableMetaGraphFailure(graphError)
        );
    }

    private async scheduleStoryPublishRetry({
        job,
        content,
        attempt,
        now,
        message,
        graphError,
    }: {
        job: PublishJobRow;
        content: ContentRow;
        attempt: number;
        now: Date;
        message: string;
        graphError?: MetaGraphErrorDetails | null;
    }) {
        const nowIso = now.toISOString();
        const delayMs = Math.max(5, this.config.retries.variantRetryDelaySeconds) * 1000;
        const nextAttemptAt = new Date(now.getTime() + delayMs).toISOString();

        const { error: jobError } = await this.supabase
            .from("publish_jobs")
            .update({
                status: "queued",
                last_error: message,
                next_attempt_at: nextAttemptAt,
                updated_at: nowIso,
            })
            .eq("id", job.id);

        if (jobError) {
            console.error(`[publish-queue] failed to defer job ${job.id} for story publish retry`, jobError);
        }

        await this.markContentStatus(content.id, "scheduled", nowIso);
        await this.logDbContext("story_publish_retry_scheduled", job.id, attempt);

        await this.insertNotification(
            content.account_id,
            "story_publish_retry",
            "Retrying instagram story publish shortly",
            this.withGraphMetadata({
                jobId: job.id,
                attempt,
                nextAttemptAt,
                contentId: content.id,
                platform: content.platform,
                placement: content.placement,
                error: message,
            }, graphError),
        );
    }

    private async markJobSucceeded(
        jobId: string,
        providerResponse: Partial<ProviderPublishResult>,
        nowIso: string,
    ): Promise<boolean> {
        const { error } = await this.supabase
            .from("publish_jobs")
            .update({
                status: "succeeded",
                provider_response: providerResponse,
                last_error: null,
                error_code: null,
                error_message: null,
                next_attempt_at: null,
                updated_at: nowIso,
            })
            .eq("id", jobId);

        if (error) {
            console.error(`[publish-queue] failed to mark job ${jobId} succeeded`, error);
        }
        return !error;
    }

    private async resolveUnsupportedScheduledContent(rows: ScheduledContentRow[], nowIso: string) {
        for (const row of rows) {
            const message = unsupportedPlatformMessage(row.platform);
            const { error } = await this.supabase
                .from("content_items")
                .update({ status: "failed", updated_at: nowIso })
                .eq("id", row.id);

            if (error) {
                console.error(`[publish-queue] failed to mark unsupported content ${row.id} failed`, error);
            }

            await this.insertNotification(
                row.account_id,
                "publish_failed",
                `Posting to ${row.platform} failed`,
                {
                    contentId: row.id,
                    platform: row.platform,
                    placement: row.placement ?? "feed",
                    error: message,
                },
            );
        }
    }

    private async resolveUnsupportedPlatformJob(jobId: string, content: ContentRow, nowIso: string) {
        const message = unsupportedPlatformMessage(content.platform);

        const { error: jobError } = await this.supabase
            .from("publish_jobs")
            .update({
                status: "failed",
                last_error: message,
                next_attempt_at: null,
                resolved_at: nowIso,
                resolution_kind: "unsupported_platform",
                resolution_note: message,
                updated_at: nowIso,
            })
            .eq("id", jobId);

        if (jobError) {
            console.error(`[publish-queue] failed to resolve unsupported job ${jobId}`, jobError);
        }

        await this.markContentStatus(content.id, "failed", nowIso);
        await this.insertNotification(
            content.account_id,
            content.placement === "story" ? "story_publish_failed" : "publish_failed",
            `Posting to ${content.platform} failed`,
            {
                jobId,
                error: message,
                contentId: content.id,
                platform: content.platform,
                placement: content.placement,
            },
        );
    }

    private async markContentStatus(contentId: string, status: ContentStatus, nowIso: string) {
        const { error } = await this.supabase
            .from("content_items")
            .update({ status, updated_at: nowIso })
            .eq("id", contentId);

        if (error) {
            console.error(`[publish-queue] failed to update content ${contentId} status to ${status}`, error);
        }
    }

    private async handleFailure({
        jobId,
        content,
        attempt,
        now,
        message,
        retryable,
        graphError,
    }: {
        jobId: string;
        content: ContentRow;
        attempt: number;
        now: Date;
        message: string;
        retryable: boolean;
        graphError?: MetaGraphErrorDetails | null;
    }) {
        const nowIso = now.toISOString();
        const allowPlacementRetry = content.placement === "feed";
        const shouldRetry = allowPlacementRetry && retryable && attempt < this.config.retries.maxAttempts;

        if (shouldRetry) {
            const delayMinutes = this.getBackoffMinutes(attempt);
            const nextAttemptAt = new Date(now.getTime() + delayMinutes * 60 * 1000).toISOString();

            const { error: jobError } = await this.supabase
                .from("publish_jobs")
                .update({
                    status: "queued",
                    last_error: message,
                    next_attempt_at: nextAttemptAt,
                    updated_at: nowIso,
                })
                .eq("id", jobId);

            if (jobError) {
                console.error(`[publish-queue] failed to reschedule job ${jobId}`, jobError);
            }

            await this.markContentStatus(content.id, "scheduled", nowIso);

            const retryCategory = content.placement === "story" ? "story_publish_retry" : "publish_retry";
            await this.insertNotification(
                content.account_id,
                retryCategory,
                `Retrying ${content.platform} ${content.placement} in ${delayMinutes} minute(s)`,
                this.withGraphMetadata({
                    jobId,
                    attempt,
                    nextAttemptAt,
                    error: message,
                    contentId: content.id,
                    platform: content.platform,
                    placement: content.placement,
                }, graphError),
            );
            return;
        }

        const { error: jobError } = await this.supabase
            .from("publish_jobs")
            .update({
                status: "failed",
                last_error: message,
                next_attempt_at: null,
                updated_at: nowIso,
            })
            .eq("id", jobId);

        if (jobError) {
            console.error(`[publish-queue] failed to mark job ${jobId} failed`, jobError);
        }

        await this.markContentStatus(content.id, "failed", nowIso);

        const failureCategory = content.placement === "story" ? "story_publish_failed" : "publish_failed";
        await this.insertNotification(content.account_id, failureCategory, `Posting to ${content.platform} failed`, this.withGraphMetadata({
            jobId,
            attempt,
            error: message,
            contentId: content.id,
            platform: content.platform,
            placement: content.placement,
        }, graphError));
    }

    private withGraphMetadata(metadata: Record<string, unknown>, graphError?: MetaGraphErrorDetails | null) {
        const compact = compactMetaGraphError(graphError);
        if (!compact) return metadata;
        return {
            ...metadata,
            graph: compact,
        };
    }

    private async forceConnectionNeedsAction(
        connection: ConnectionRow,
        accountId: string,
        reason: string,
        nowIso: string,
    ) {
        if (connection.status === "needs_action") {
            return;
        }

        const { error } = await this.supabase
            .from("social_connections")
            .update({ status: "needs_action", updated_at: nowIso })
            .eq("id", connection.id);

        if (error) {
            console.error(`[publish-queue] failed to flag connection ${connection.id}`, error);
            return;
        }

        await this.insertNotification(
            accountId,
            "connection_needs_action",
            `${connection.display_name ?? connection.provider} needs to be reconnected`,
            {
                connectionId: connection.id,
                provider: connection.provider,
                reason,
            },
        );
    }

    /**
     * Returns the brand's entitlement state when it may NOT publish, or null when
     * it may. Reads the shared billing_enforcement switch first: while it is off
     * nothing is held. A lookup failure logs and returns null (publish): this is
     * a billing control, and stopping every brand's posts on a transient read
     * error would hurt paying customers more than one unpaid post going out.
     */
    protected async checkPublishHold(accountId: string, now: Date): Promise<EntitlementState | null> {
        try {
            const { data: flag, error: flagError } = await this.supabase
                .from("app_flags")
                .select("enabled")
                .eq("name", "billing_enforcement")
                .maybeSingle<{ enabled: boolean }>();
            if (flagError) throw flagError;
            if (flag?.enabled !== true) return null;

            const { data: account, error: accountError } = await this.supabase
                .from("accounts")
                .select("archived_at, billing_override")
                .eq("id", accountId)
                .maybeSingle<{ archived_at: string | null; billing_override: "comped" | "suspended" | null }>();
            if (accountError) throw accountError;
            if (!account) return null;

            let subscription: EntitlementInput["subscription"] = null;
            if (!account.archived_at && !account.billing_override) {
                subscription = await this.loadNewestSubscription(accountId);
            }

            const state = resolveEntitlement({
                archivedAt: account.archived_at,
                billingOverride: account.billing_override,
                subscription,
                now,
            });
            return mayPublish(state) ? null : state;
        } catch (error) {
            console.error(`[publish-queue] entitlement check failed for account ${accountId}; publishing`, error);
            return null;
        }
    }

    /**
     * The brand's newest stored subscription. Reads current_period_start (the
     * start of an unpaid period, which past-due grace is measured from). If
     * that column does not exist yet (this function deployed before migration
     * 20260926120000_subscriptions_period_start.sql), it reads the old columns
     * instead and the rules fall back to the period end, so deploy order is safe.
     */
    private async loadNewestSubscription(accountId: string): Promise<EntitlementInput["subscription"]> {
        type SubscriptionRow = {
            status: StripeSubscriptionStatus;
            current_period_start?: string | null;
            current_period_end: string | null;
        };
        const read = (columns: string) =>
            this.supabase
                .from("subscriptions")
                .select(columns)
                .eq("account_id", accountId)
                .order("stripe_state_at", { ascending: false })
                .limit(1)
                .maybeSingle<SubscriptionRow>();

        let { data, error } = await read("status, current_period_start, current_period_end");
        if (error && isMissingColumnError(error)) {
            console.warn("[publish-queue] subscriptions.current_period_start is missing; using the period end for past-due grace");
            ({ data, error } = await read("status, current_period_end"));
        }
        if (error) throw error;
        if (!data) return null;
        return {
            status: data.status,
            currentPeriodStart: data.current_period_start ?? null,
            currentPeriodEnd: data.current_period_end,
        };
    }

    private async holdJob(job: PublishJobRow, accountId: string, state: EntitlementState, nowIso: string) {
        const message = HOLD_MESSAGES[state] ?? "On hold: this brand cannot publish right now.";
        const { error } = await this.supabase
            .from("publish_jobs")
            .update({
                status: "held",
                hold_reason: "entitlement",
                // The lock bumped the attempt; a hold is not an attempt.
                attempt: job.attempt ?? 0,
                last_error: message,
                updated_at: nowIso,
            })
            .eq("id", job.id);
        if (error) {
            console.error(`[publish-queue] failed to hold job ${job.id}`, error);
            return;
        }
        await this.insertNotification(accountId, "publish_held", message, {
            job_id: job.id,
            content_item_id: job.content_item_id,
            entitlement: state,
        });
    }

    private async insertNotification(
        accountId: string,
        category: string,
        message: string,
        metadata?: Record<string, unknown>,
    ) {
        const { error } = await this.supabase
            .from("notifications")
            .insert({
                account_id: accountId,
                category,
                message,
                metadata: metadata ?? null,
            });

        if (error) {
            console.error("[publish-queue] failed to insert notification", error);
        }
    }

    /**
     * Stop a job whose post may not be published. The job fails without a
     * provider call and the post keeps its status: a draft stays a draft, and
     * approving it re-arms this job (approveDraftContent). A job should never
     * have been armed for such a post, so the refusal is made visible: the
     * notify-failures cron emails the owner the message below, and the warning
     * shows in the edge function logs.
     */
    private async refuseJob(job: PublishJobRow, content: ContentRow, message: string, nowIso: string) {
        console.warn(`[publish-queue] refused job ${job.id}: content ${content.id} is not publishable`, {
            status: content.status,
            deleted: Boolean(content.deleted_at),
        });

        const { error } = await this.supabase
            .from("publish_jobs")
            .update({
                status: "failed",
                // The lock bumped the attempt; a refusal is not an attempt.
                attempt: job.attempt ?? 0,
                last_error: message,
                error_message: message,
                error_code: CONTENT_NOT_PUBLISHABLE_CODE,
                next_attempt_at: null,
                updated_at: nowIso,
            })
            .eq("id", job.id);

        if (error) {
            console.error(`[publish-queue] failed to refuse job ${job.id}`, error);
        }
    }

    private async markJobMissingContent(jobId: string, nowIso: string) {
        const { error } = await this.supabase
            .from("publish_jobs")
            .update({
                status: "failed",
                last_error: "Content item missing",
                next_attempt_at: null,
                updated_at: nowIso,
            })
            .eq("id", jobId);

        if (error) {
            console.error(`[publish-queue] failed to mark job ${jobId} missing content`, error);
        }
    }

    private extractErrorMessage(error: unknown) {
        if (error instanceof Error && typeof error.message === "string") {
            return error.message;
        }
        if (typeof error === "string") {
            return error;
        }
        try {
            return JSON.stringify(error);
        } catch {
            return "Unknown error";
        }
    }
}
