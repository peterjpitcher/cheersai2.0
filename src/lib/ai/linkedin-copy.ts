/**
 * Copy for a LinkedIn company page
 * (tasks/SPEC-linkedin-pinterest-and-new-brands.md, Piece 4). A call of its own,
 * with its own prompt and reply shape, so the Facebook and Instagram prompts,
 * schema and tidying are untouched by it.
 */

import { zodResponseFormat } from 'openai/helpers/zod';
import { z } from 'zod';

import { isHospitalityBusiness } from '@/lib/ai/business-type';
import { getOpenAIClient } from '@/lib/ai/client';
import { AI_MAX_OUTPUT_TOKENS } from '@/lib/ai/limits';
import { abortWith } from '@/lib/ai/abort';
import { AI_OWNER_MESSAGES } from '@/lib/ai/generate';
import { copyTimeoutMs, isReasoningModel, resolveCopyModel } from '@/lib/ai/models';
import { removeBannedPhraseSentences, replaceEmDashes } from '@/lib/ai/postprocess';
import { trackAiCall } from '@/lib/ai/usage';
import { BANNED_PHRASES } from '@/lib/ai/voice';
import { normalizeHashtags, stripHashtagsFromBody } from '@/lib/publishing/copy-rules';
import type { BrandProfile } from '@/lib/settings/data';
import { stripMarkdown } from '@/lib/utils/markdown';

/** LinkedIn's limit on a post's wording. */
export const LINKEDIN_HARD_LIMIT = 3000;
/** What the model is asked to stay under: well inside the limit, and readable. */
export const LINKEDIN_SOFT_TARGET = 1300;
export const LINKEDIN_MAX_HASHTAGS = 5;

export const LinkedInCopySchema = z.object({
  body: z.string().describe('LinkedIn company page post. No hashtags and no markdown'),
  hashtags: z.array(z.string()).nullable().describe('Relevant hashtags with # prefix, 3 to 5 at most'),
});

export type LinkedInCopyResponse = z.infer<typeof LinkedInCopySchema>;

/** The owner's own switches, which the check at approval holds the post to. */
export interface LinkedInCopyOptions {
  includeHashtags?: boolean;
  includeEmojis?: boolean;
}

export function buildLinkedInSystemPrompt(brand: BrandProfile, options: LinkedInCopyOptions = {}): string {
  const hospitality = isHospitalityBusiness(brand.businessType);
  const list = (label: string, values: readonly string[]): string | null =>
    values.length ? `${label}: ${values.map((value) => value.trim()).filter(Boolean).join('; ')}` : null;

  return [
    'You write posts for a company page on LinkedIn, in British English.',
    hospitality
      ? 'The company is a hospitality business. Write as its team, warmly and plainly.'
      : 'This is not a pub, bar or restaurant. Use no pub or hospitality wording (no tables, drinks, visits or "pop in") unless the brief itself is about that.',
    brand.businessType ? `Kind of business: ${brand.businessType}` : null,
    brand.businessDescription ? `About the business: ${brand.businessDescription}` : null,
    'Tone: professional but human. First person plural ("we"). No hype, no clickbait, no "I am thrilled to announce".',
    `Length: aim for 400 to ${LINKEDIN_SOFT_TARGET} characters in short paragraphs. Never more than ${LINKEDIN_HARD_LIMIT}.`,
    'Open with a specific, useful first line: only the first two lines show before "see more".',
    options.includeEmojis === false ? 'Use no emojis.' : 'Use at most two emojis, and none is fine.',
    options.includeHashtags === false
      ? 'Use no hashtags: return null in the hashtags field.'
      : 'Put no hashtags in the body: return 3 to 5 in the hashtags field.',
    'Include a web address only if the brief gives one, written exactly as given.',
    'Never invent facts, figures, names, prices, clients or results. If a detail is not in the brief, leave it out.',
    'Never use an em dash.',
    list('Do not mention', brand.bannedTopics),
    list('Never use these phrases', [...BANNED_PHRASES, ...brand.bannedPhrases]),
    'Output JSON matching the schema exactly, with no commentary.',
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');
}

/** The reply made safe to show: no markdown or em dash, banned wording removed, hashtags apart. */
export function tidyLinkedInCopy(
  raw: LinkedInCopyResponse,
  brand: BrandProfile,
  options: LinkedInCopyOptions = {},
): { copy: LinkedInCopyResponse; warnings: string[] } {
  let body = replaceEmDashes(stripMarkdown(raw.body ?? '')).trim();
  body = removeBannedPhraseSentences(body, [...BANNED_PHRASES, ...brand.bannedPhrases, ...brand.bannedTopics].filter((p) => p.trim()));
  // Hashtags typed into the body join the list, so they are never printed twice.
  const inBody = body.match(/(?<=^|\s)#[\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*/gu) ?? [];
  if (inBody.length) body = stripHashtagsFromBody(body);
  // At most three emojis pass the check at approval, so any more are dropped here.
  let emojis = 0;
  const emojiLimit = options.includeEmojis === false ? 0 : 3;
  body = body.replace(/\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/gu, (emoji) =>
    (emojis += 1) <= emojiLimit ? emoji : '',
  );
  body = body.replace(/[^\S\n]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

  const hashtags =
    options.includeHashtags === false ? null : (normalizeHashtags([...(raw.hashtags ?? []), ...inBody], 'linkedin') ?? null);
  const warnings =
    body.length > LINKEDIN_HARD_LIMIT
      ? [`LinkedIn: the post is longer than ${LINKEDIN_HARD_LIMIT} characters. Shorten it before scheduling.`]
      : [];
  return { copy: { body, hashtags }, warnings };
}

export async function generateLinkedInCopy(options: {
  signal?: AbortSignal;
  brand: BrandProfile;
  userPrompt: string;
  temperature: number;
  accountId: string;
  includeHashtags?: boolean;
  includeEmojis?: boolean;
}): Promise<{ copy: LinkedInCopyResponse; warnings: string[] }> {
  const client = getOpenAIClient();
  const controller = new AbortController();
  abortWith(controller, options.signal);
  const model = resolveCopyModel();
  const reasoning = isReasoningModel(model);
  const timeout = setTimeout(() => controller.abort(), copyTimeoutMs(model));

  try {
    const completion = await trackAiCall({ accountId: options.accountId, feature: 'post_copy' }, model, () =>
      client.chat.completions.parse(
        {
          model,
          max_completion_tokens: AI_MAX_OUTPUT_TOKENS,
          ...(reasoning ? {} : { temperature: options.temperature }),
          messages: [
            { role: 'system', content: buildLinkedInSystemPrompt(options.brand, options) },
            { role: 'user', content: options.userPrompt },
          ],
          response_format: zodResponseFormat(LinkedInCopySchema, 'linkedin_copy'),
        },
        { signal: controller.signal },
      ),
    );
    const parsed = completion.choices[0]?.message?.parsed;
    if (!parsed) throw new Error(AI_OWNER_MESSAGES.empty);
    return tidyLinkedInCopy(parsed, options.brand, options);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(reasoning ? AI_OWNER_MESSAGES.timeoutLong : AI_OWNER_MESSAGES.timeout);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
