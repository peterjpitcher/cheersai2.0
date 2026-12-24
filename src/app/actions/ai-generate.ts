'use server';

/**
 * Server actions for AI content generation (AI-01, AI-02, AI-03).
 *
 * The wizard calls these through /api/create/generate, so posts are written side
 * by side rather than one after another.
 *
 * generateContent: generates platform-specific copy from a brief
 * regenerateWithModifier: regenerates with an appended instruction modifier
 */

import { unstable_rethrow } from 'next/navigation';

import { contentBriefSchema, type ContentBrief } from '@/features/create/schemas/content-schemas';
import { AI_DAILY_GENERATIONS_PER_BRAND, CURRENT_COPY_MAX_CHARS } from '@/lib/ai/limits';
import { consumeAuthRateLimit } from '@/lib/auth/rate-limit';
import { AI_OWNER_MESSAGES } from '@/lib/ai/generate';
import type { PostprocessResult } from '@/lib/ai/postprocess';
import { resolveCopyModel } from '@/lib/ai/models';
import { campaignSlotPlanSchema, type CampaignSlotPlan } from '@/lib/ai/slot-jobs';
import { loadBrandProfile, loadMediaMetadata, writeCopy } from '@/lib/ai/write-copy';
import { requireEntitledContext } from '@/lib/billing/entitlement-server';
import { ownerMessage } from '@/lib/errors/owner-message';
import { createLogger } from '@/lib/logging';
import { isBlockedPlatform } from '@/lib/platforms/registry';
import type { BrandFeatures } from '@/lib/auth/types';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('ai-generate');

/**
 * The brief without any platform this brand may not use: a server action takes
 * any payload, so the browser's choice is never trusted.
 */
function allowedBrief(brief: ContentBrief, features: BrandFeatures | undefined): ContentBrief {
  if (!brief.platforms?.some((platform) => isBlockedPlatform(platform, features))) return brief;
  return { ...brief, platforms: brief.platforms.filter((platform) => !isBlockedPlatform(platform, features)) } as ContentBrief;
}

const AI_OWNER_MESSAGE_SET = new Set<string>(Object.values(AI_OWNER_MESSAGES));

/**
 * What the create screen shows when generation fails: a message written for
 * owners as it is (plan on hold, AI timed out), otherwise plain words. OpenAI's
 * and the database's own text goes to the log (tasks/SPEC-plain-error-messages.md).
 */
function generationFailureMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && AI_OWNER_MESSAGE_SET.has(error.message)) return error.message;
  return ownerMessage(error, fallback);
}

/**
 * Optional media + schedule context passed from the create wizard.
 *
 * Only mediaIds, scheduledAt, slotLabel and campaign are honoured. Every
 * temporal fact is derived on the server (writeCopy) from the brief plus
 * scheduledAt, so one clock and one implementation feed the prompt, the
 * post-processor and the stored generation params. The wizard no longer
 * computes them in the browser.
 */
interface GenerationContextInput {
  mediaIds?: string[];
  scheduledAt?: string | null;
  slotLabel?: string; // e.g. "Event day", "2 weeks out", "Launch", "Week 3"
  /** Event campaigns: this post's job and how the campaign's other posts opened (B3). */
  campaign?: CampaignSlotPlan;
  /** The post as it reads now, per platform, when a change to it is asked for. */
  currentCopy?: Partial<Record<string, string>>;
  /** Set by the route that serves the wizard: the request's own, so closing the page stops the work. */
  signal?: AbortSignal;
}

const AI_ALLOWANCE_UNKNOWN =
  "We could not check today's AI allowance, so nothing was written. Please try again in a few minutes.";

/**
 * Count one post against the brand's daily allowance. Returns why nothing may be
 * written, or null. Fails closed: a limiter that cannot answer refuses.
 */
async function refusedByAllowance(accountId: string): Promise<string | null> {
  try {
    const decision = await consumeAuthRateLimit('ai_post_generation', { email: '', ip: '', accountId });
    if (decision.status === 'allowed') return null;
    const hours = Math.max(1, Math.ceil(decision.retryAfterSeconds / 3600));
    return `This brand has used its AI writing allowance of ${AI_DAILY_GENERATIONS_PER_BRAND} posts in 24 hours. Try again in about ${hours} hour${hours === 1 ? '' : 's'}.`;
  } catch (error) {
    logger.error('AI allowance check failed', toLoggableError(error), { accountId });
    return AI_ALLOWANCE_UNKNOWN;
  }
}

/** The brief as the schema accepts it: a server call takes any payload. */
function checkBrief(brief: unknown): { ok: true; brief: ContentBrief } | { ok: false; error: string } {
  const parsed = contentBriefSchema.safeParse(brief);
  return parsed.success
    ? { ok: true, brief: parsed.data }
    : { ok: false, error: parsed.error.issues[0]?.message ?? 'Check the brief and try again.' };
}

function cappedCopy(current: GenerationContextInput['currentCopy']): GenerationContextInput['currentCopy'] {
  if (!current) return undefined;
  return Object.fromEntries(
    Object.entries(current)
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
      .map(([platform, text]) => [platform, text.slice(0, CURRENT_COPY_MAX_CHARS)]),
  );
}

/** Shown when the wizard sends a campaign plan the server cannot use. */
const CAMPAIGN_PLAN_REFUSED = 'We could not write this post. Refresh the page and try again.';

type CampaignPlanCheck = { ok: true; campaign?: CampaignSlotPlan } | { ok: false; reason: string };

/**
 * The wizard's campaign plan (tasks/SPEC-event-copy-engine.md B3), checked
 * here because a server action accepts any payload: event briefs only, a known
 * job, a place within the campaign, and bounded lists of openings and
 * questions. The host named in the prompt always comes from the brief.
 */
function checkCampaignPlan(brief: ContentBrief, plan: unknown): CampaignPlanCheck {
  if (plan === undefined) return { ok: true };
  if (brief.contentType !== 'event') return { ok: false, reason: 'a campaign plan for a brief that is not an event' };
  const parsed = campaignSlotPlanSchema.safeParse(plan);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, reason: `${issue?.path.join('.') || 'plan'}: ${issue?.message ?? 'not a campaign plan'}` };
  }
  const host = brief.facts?.host?.trim() || null;
  if (parsed.data.job === 'meet_the_host' && !host) return { ok: false, reason: 'meet the host, but the brief names no host' };
  return { ok: true, campaign: { ...parsed.data, host } };
}

/**
 * Generate platform-specific copy from a content brief.
 *
 * 1. Authenticates the user
 * 2. Loads brand voice from profiles table
 * 3. Builds system/user prompts
 * 4. Calls OpenAI with structured outputs
 * 5. Post-processes the result (banned phrases, emoji/hashtag clamping)
 * 6. Stores generation params on content_items
 * 7. Returns processed copy with any warnings
 */
export async function generateContent(
  contentId: string,
  brief: ContentBrief,
  context?: GenerationContextInput,
): Promise<{ data?: PostprocessResult; error?: string }> {
  try {
    const { supabase, accountId, features } = await requireEntitledContext('create');
    const checked = checkBrief(allowedBrief(brief, features));
    if (!checked.ok) return { error: checked.error };
    brief = checked.brief;

    const plan = checkCampaignPlan(brief, context?.campaign);
    if (!plan.ok) {
      logger.warn('generateContent refused a campaign plan', { contentId, reason: plan.reason });
      return { error: CAMPAIGN_PLAN_REFUSED };
    }

    // Load the configured brand voice (key phrases, banned phrases, signatures,
    // tone sliders) from the brand_profile table, the same store the
    // Settings > Brand Voice form writes to.
    const brand = await loadBrandProfile(supabase, accountId);

    // Load media metadata for context-aware generation
    const mediaMetadata = await loadMediaMetadata(supabase, accountId, context?.mediaIds);

    const refused = await refusedByAllowance(accountId);
    if (refused) return { error: refused };

    const { processed, temporal, temperature } = await writeCopy({
      signal: context?.signal instanceof AbortSignal ? context.signal : undefined,
      brief,
      brand,
      accountId,
      scheduledAt: context?.scheduledAt,
      slotLabel: context?.slotLabel,
      media: mediaMetadata,
      campaign: plan.campaign,
    });

    // Store generation params only: body_draft holds the wizard's own saved state
    await supabase
      .from('content_items')
      .update({
        ai_generation_params: {
          brief,
          generationContext: {
            mediaIds: context?.mediaIds,
            scheduledAt: context?.scheduledAt,
            slotLabel: context?.slotLabel,
            campaign: plan.campaign,
            ...temporal,
            mediaMetadata: mediaMetadata.length > 0 ? mediaMetadata : undefined,
          },
          temperature,
          model: resolveCopyModel(),
        },
      })
      .eq('id', contentId)
      .eq('account_id', accountId);

    return { data: processed };
  } catch (error) {
    unstable_rethrow(error);
    logger.error('generateContent failed', toLoggableError(error), { contentId });
    return { error: generationFailureMessage(error, 'We could not write the copy just now. Please try again.') };
  }
}

/**
 * Regenerate copy with a modifier appended to the prompt (AI-03).
 *
 * Same flow as generateContent but includes a modifier instruction
 * appended to the user prompt for targeted adjustments.
 */
export async function regenerateWithModifier(
  contentId: string,
  brief: ContentBrief,
  modifier: string,
  context?: GenerationContextInput,
): Promise<{ data?: PostprocessResult; error?: string }> {
  try {
    const { supabase, accountId, features } = await requireEntitledContext('create');
    const checked = checkBrief(allowedBrief(brief, features));
    if (!checked.ok) return { error: checked.error };
    brief = checked.brief;

    const plan = checkCampaignPlan(brief, context?.campaign);
    if (!plan.ok) {
      logger.warn('regenerateWithModifier refused a campaign plan', { contentId, reason: plan.reason });
      return { error: CAMPAIGN_PLAN_REFUSED };
    }

    // Load the configured brand voice, as generateContent does.
    const brand = await loadBrandProfile(supabase, accountId);

    // Load media metadata for context-aware generation
    const mediaMetadata = await loadMediaMetadata(supabase, accountId, context?.mediaIds);

    const refused = await refusedByAllowance(accountId);
    if (refused) return { error: refused };

    const { processed, temporal, temperature } = await writeCopy({
      signal: context?.signal instanceof AbortSignal ? context.signal : undefined,
      brief,
      brand,
      accountId,
      scheduledAt: context?.scheduledAt,
      slotLabel: context?.slotLabel,
      media: mediaMetadata,
      modifier,
      currentCopy: cappedCopy(context?.currentCopy),
      campaign: plan.campaign,
    });

    // Store generation params with modifier
    await supabase
      .from('content_items')
      .update({
        ai_generation_params: {
          brief,
          modifier,
          generationContext: {
            mediaIds: context?.mediaIds,
            scheduledAt: context?.scheduledAt,
            slotLabel: context?.slotLabel,
            campaign: plan.campaign,
            ...temporal,
            mediaMetadata: mediaMetadata.length > 0 ? mediaMetadata : undefined,
          },
          temperature,
          model: resolveCopyModel(),
        },
      })
      .eq('id', contentId)
      .eq('account_id', accountId);

    return { data: processed };
  } catch (error) {
    unstable_rethrow(error);
    logger.error('regenerateWithModifier failed', toLoggableError(error), { contentId });
    return { error: generationFailureMessage(error, 'We could not rewrite the copy just now. Please try again.') };
  }
}
