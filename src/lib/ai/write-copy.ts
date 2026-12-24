import type { SupabaseClient } from '@supabase/supabase-js';

import type { ContentBrief } from '@/features/create/schemas/content-schemas';
import { isHospitalityBusiness } from '@/lib/ai/business-type';
import { generatePlatformCopy } from '@/lib/ai/generate';
import { generatePinterestCopy } from '@/lib/ai/pinterest-copy';
import { generateLinkedInCopy } from '@/lib/ai/linkedin-copy';
import { findCopyIssues, postprocessCopy, type PostprocessResult } from '@/lib/ai/postprocess';
import { INSTAGRAM_HASHTAG_LIMIT, buildSystemPrompt, buildUserPrompt } from '@/lib/ai/prompts';
import type { CampaignSlotPlan } from '@/lib/ai/slot-jobs';
import { getTemperature } from '@/lib/ai/temperature';
import { BANNED_PHRASES, type BrandVoiceConfig } from '@/lib/ai/voice';
import { buildGenerationTemporalContext, type GenerationTemporalContext } from '@/lib/create/temporal-context';
import type { BrandProfile } from '@/lib/settings/data';
import { isSchemaMissingError } from '@/lib/supabase/errors';
import { readFailure } from '@/lib/supabase/read';

/**
 * Writing one post's copy, shared by the create wizard's server actions and the
 * ops tool that rewrites scheduled posts (tasks/SPEC-event-copy-engine.md B1
 * and B8), so both go through exactly the same prompts, tidying and checks.
 */

const MAX_HASHTAGS: Record<string, number> = { facebook: 5, instagram: INSTAGRAM_HASHTAG_LIMIT };
const MAX_EMOJIS: Record<string, number> = { facebook: 3, instagram: 3 };
const MAX_WORDS: Record<string, number> = { facebook: 300, instagram: 150 };

export interface MediaMetadata {
  id: string;
  fileName: string;
  mediaType: 'image' | 'video';
  tags: string[];
  aspectClass?: 'square' | 'story' | 'landscape';
}

export interface WriteCopyInput {
  brief: ContentBrief;
  brand: BrandProfile;
  accountId: string;
  scheduledAt?: string | null;
  slotLabel?: string;
  media?: MediaMetadata[];
  modifier?: string;
  /** The post as it reads now, per platform, to be edited rather than written afresh. */
  currentCopy?: Partial<Record<string, string>>;
  /** This post's job and its campaign's earlier posts (B3). */
  campaign?: CampaignSlotPlan;
  /** Aborted when whoever asked has gone away: the model calls stop. */
  signal?: AbortSignal;
}

export interface WriteCopyResult {
  processed: PostprocessResult;
  temporal: GenerationTemporalContext;
  temperature: number;
}

/** The brand's own signatures, Facebook and Instagram only. */
export function brandSignatures(brand: BrandProfile): Record<string, string> {
  const signatures: Record<string, string> = {};
  if (brand.facebookSignature?.trim()) signatures.facebook = brand.facebookSignature.trim();
  if (brand.instagramSignature?.trim()) signatures.instagram = brand.instagramSignature.trim();
  return signatures;
}

/** A brand_profile row as the prompts expect it, with safe defaults. */
export function toBrandProfile(row: Record<string, unknown> | null | undefined): BrandProfile {
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
  const number = (value: unknown, fallback: number): number => {
    const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);
  return {
    toneFormal: number(row?.tone_formal, 0.5),
    tonePlayful: number(row?.tone_playful, 0.5),
    keyPhrases: list(row?.key_phrases),
    bannedTopics: list(row?.banned_topics),
    bannedPhrases: list(row?.banned_phrases),
    defaultHashtags: list(row?.default_hashtags),
    defaultEmojis: list(row?.default_emojis),
    instagramSignature: text(row?.instagram_signature),
    facebookSignature: text(row?.facebook_signature),
    businessType: text(row?.business_type),
    businessDescription: text(row?.business_description),
  };
}

const BRAND_PROFILE_COLUMNS =
  'tone_formal, tone_playful, key_phrases, banned_topics, banned_phrases, default_hashtags, default_emojis, instagram_signature, facebook_signature, business_type, business_description';

/**
 * Load the brand voice profile. A brand that has not set one gets the safe
 * defaults; a failed read throws, because copy written without the voice and the
 * banned phrases would look like success. A database that is missing the table
 * or a column (a migration not applied) keeps the defaults and is logged.
 */
export async function loadBrandProfile(db: SupabaseClient, accountId: string): Promise<BrandProfile> {
  const { data, error } = await db
    .from('brand_profile')
    .select(BRAND_PROFILE_COLUMNS)
    .eq('account_id', accountId)
    .maybeSingle<Record<string, unknown>>();
  if (error) {
    const failure = readFailure('the brand voice', error, { accountId });
    if (!isSchemaMissingError(error)) throw failure;
  }
  return toBrandProfile(data);
}

/** Load media asset metadata from DB, preserving the caller's selected order. */
export async function loadMediaMetadata(
  db: SupabaseClient,
  accountId: string,
  mediaIds?: string[] | null,
): Promise<MediaMetadata[]> {
  if (!mediaIds?.length) return [];

  const { data: mediaAssets, error } = await db
    .from('media_assets')
    .select('id, file_name, media_type, tags, aspect_class')
    .in('id', mediaIds)
    .eq('account_id', accountId);

  // Writing without the pictures would look like success, so the caller is told.
  if (error || !mediaAssets) {
    throw new Error(`Could not read the attached pictures: ${error?.message ?? 'no data returned'}`);
  }

  // Preserve the caller's selected order (important for carousel position)
  const assetMap = new Map(mediaAssets.map((asset) => [asset.id as string, asset]));
  return mediaIds.flatMap((id) => {
    const asset = assetMap.get(id);
    if (!asset) return [];
    return [{
      id: asset.id as string,
      fileName: (asset.file_name as string | null) ?? 'unnamed',
      mediaType: ((asset.media_type as string | null) ?? 'image') as 'image' | 'video',
      tags: Array.isArray(asset.tags) ? (asset.tags as string[]) : [],
      aspectClass: (asset.aspect_class as MediaMetadata['aspectClass'] | null) ?? undefined,
    }];
  });
}

/**
 * Write, tidy and check one post. When the first draft breaks the house style
 * (a stock opening, repeated filler, more than one question or an empty one, or
 * its campaign plan: a question it may not ask, an opening or question reused),
 * the model rewrites once with the problems listed; anything still wrong after
 * that is returned as a warning for the owner rather than blocking the post.
 *
 * LinkedIn and Pinterest, when the brief names them, are each written by their
 * own call and added to the result. The caller has already checked the brand may
 * use them.
 */
export async function writeCopy(input: WriteCopyInput): Promise<WriteCopyResult> {
  const platforms = input.brief.platforms as readonly string[];
  if (!platforms.includes('linkedin') && !platforms.includes('pinterest')) return writeMetaCopy(input);

  // The Meta call is given exactly the brief it would have had without the others.
  const metaPlatforms = input.brief.platforms.filter((platform) => platform !== 'linkedin' && platform !== 'pinterest');
  // Both are worked out from the brief and the slot's time alone, so the calls can run side by side.
  const temporal = buildGenerationTemporalContext({
    contentType: input.brief.contentType,
    brief: input.brief as unknown as Record<string, unknown>,
    scheduledAt: input.scheduledAt,
  });
  const temperature = getTemperature(input.brief.contentType);
  const shared = (platform: 'linkedin' | 'pinterest') => ({
    brand: input.brand,
    accountId: input.accountId,
    ...(input.signal ? { signal: input.signal } : {}),
    temperature,
    includeHashtags: input.brief.includeHashtags !== false,
    includeEmojis: input.brief.includeEmojis !== false,
    // Without the CTA links: the link is added when the post is put together.
    userPrompt: buildUserPrompt({ ...input.brief, platforms: [platform], ctaLinks: undefined } as ContentBrief, input.modifier, {
      scheduledAt: input.scheduledAt,
      media: input.media?.length ? input.media : undefined,
      slotLabel: input.slotLabel,
      ...temporal,
      generalBusiness: !isHospitalityBusiness(input.brand.businessType),
      currentCopy: input.currentCopy?.[platform] ? { [platform]: input.currentCopy[platform] } : undefined,
    }),
  });
  const [meta, linkedIn, pinterest] = await Promise.all([
    metaPlatforms.length
      ? writeMetaCopy({ ...input, brief: { ...input.brief, platforms: metaPlatforms } as ContentBrief })
      : null,
    platforms.includes('linkedin') ? generateLinkedInCopy(shared('linkedin')) : null,
    platforms.includes('pinterest') ? generatePinterestCopy(shared('pinterest')) : null,
  ]);
  const copy = meta?.processed.copy ?? {
    facebook: { body: '', cta_text: null, hashtags: null },
    instagram: { body: '', hashtags: null, link_in_bio_line: null },
  };
  return {
    processed: {
      copy: {
        ...copy,
        ...(linkedIn ? { linkedin: linkedIn.copy } : {}),
        ...(pinterest ? { pinterest: pinterest.copy } : {}),
      },
      warnings: [...(meta?.processed.warnings ?? []), ...(linkedIn?.warnings ?? []), ...(pinterest?.warnings ?? [])],
    },
    temporal,
    temperature,
  };
}

async function writeMetaCopy(input: WriteCopyInput): Promise<WriteCopyResult> {
  const { brief, brand, accountId, scheduledAt, slotLabel, media, modifier, campaign, currentCopy, signal } = input;
  const voiceConfig: BrandVoiceConfig = {
    tone: brief.tone,
    style: null,
    defaultCta: null,
    platformSignatures: brandSignatures(brand),
  };
  // Rotates the saved key phrases between a campaign's posts, stable per slot.
  const systemPrompt = buildSystemPrompt(brief.contentType, brief.tone, voiceConfig, brand, {
    keyPhraseSeed: `${slotLabel ?? ''}|${scheduledAt ?? ''}`,
  });
  // Every temporal fact is derived here from the brief and the slot's time, so
  // one clock feeds the prompt, the tidying and the stored generation params.
  // An absent scheduledAt means "publish now" and resolves against the server
  // clock; an unparseable one yields no temporal claims rather than "now".
  const temporal = buildGenerationTemporalContext({
    contentType: brief.contentType,
    brief: brief as unknown as Record<string, unknown>,
    scheduledAt,
  });
  const generalBusiness = !isHospitalityBusiness(brand.businessType);
  const userPrompt = buildUserPrompt(brief, modifier, {
    scheduledAt,
    media: media?.length ? media : undefined,
    slotLabel,
    ...temporal,
    campaign,
    generalBusiness,
    currentCopy: currentCopy && Object.fromEntries(
      (brief.platforms as readonly string[]).map((platform) => [platform, currentCopy[platform]]),
    ),
  });
  const temperature = getTemperature(brief.contentType);
  const postprocessConfig: Parameters<typeof postprocessCopy>[1] = {
    maxHashtags: MAX_HASHTAGS,
    maxEmojis: MAX_EMOJIS,
    maxWords: MAX_WORDS,
    bannedPhrases: [...BANNED_PHRASES, ...brand.bannedPhrases.map((phrase) => phrase.trim()).filter(Boolean)],
    platformSignatures: voiceConfig.platformSignatures,
    defaultCta: voiceConfig.defaultCta,
    ctaLinks: brief.ctaLinks ?? null,
    eventStartIso: temporal.eventStart ?? null,
    allowedRelativeWording: temporal.allowedRelativeWording,
    protectedTerms: [brief.title, brief.contentType === 'event' ? brief.eventName : ''].filter(Boolean),
    eventName: brief.contentType === 'event' ? brief.eventName : null,
    generalBusiness,
  };

  const first = postprocessCopy(
    await generatePlatformCopy({ systemPrompt, userPrompt, temperature, usageAccountId: accountId, ...(signal ? { signal } : {}) }),
    postprocessConfig,
  );
  const issues = findCopyIssues(first.copy, brief.platforms, campaign);
  if (!issues.length) return { processed: first, temporal, temperature };

  const rewritten = postprocessCopy(
    await generatePlatformCopy({
      systemPrompt,
      userPrompt: `${userPrompt}\n\nYour first draft broke these house-style rules. Write it again, fixing every one:\n${issues.map((issue) => `- ${issue}`).join('\n')}`,
      temperature,
      usageAccountId: accountId,
      ...(signal ? { signal } : {}),
    }),
    postprocessConfig,
  );
  const remaining = findCopyIssues(rewritten.copy, brief.platforms, campaign);
  return {
    processed: {
      ...rewritten,
      warnings: [...rewritten.warnings, ...remaining.map((issue) => `House style: ${issue}`)],
    },
    temporal,
    temperature,
  };
}
