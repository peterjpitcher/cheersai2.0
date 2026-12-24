/**
 * Wording for a pin (tasks/SPEC-linkedin-pinterest-and-new-brands.md, Piece 6).
 * A call of its own, with its own prompt and reply shape, so the Facebook and
 * Instagram prompts, schema and tidying are untouched by it.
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
import { PINTEREST_LIMITS } from '@/lib/publishing/pin';
import type { BrandProfile } from '@/lib/settings/data';
import { stripMarkdown } from '@/lib/utils/markdown';

/** What the model is asked to stay under: well inside Pinterest's 800. */
export const PINTEREST_SOFT_TARGET = 500;
export const PINTEREST_MAX_HASHTAGS = 3;

export const PinterestCopySchema = z.object({
  title: z.string().describe('Pin title. No hashtags and no markdown'),
  body: z.string().describe('Pin description. No hashtags, no markdown and no web address'),
  hashtags: z.array(z.string()).nullable().describe('Relevant hashtags with # prefix, 0 to 3'),
});

export type PinterestCopyResponse = z.infer<typeof PinterestCopySchema>;

/** The owner's own switches, which the check at approval holds the post to. */
export interface PinterestCopyOptions {
  includeHashtags?: boolean;
  includeEmojis?: boolean;
}

export function buildPinterestSystemPrompt(brand: BrandProfile, options: PinterestCopyOptions = {}): string {
  const list = (label: string, values: readonly string[]): string | null =>
    values.length ? `${label}: ${values.map((value) => value.trim()).filter(Boolean).join('; ')}` : null;

  return [
    'You write pins for a business on Pinterest, in British English.',
    isHospitalityBusiness(brand.businessType)
      ? 'The business is a hospitality business. Write as its team, warmly and plainly.'
      : 'This is not a pub, bar or restaurant. Use no pub or hospitality wording (no tables, drinks, visits or "pop in") unless the brief itself is about that.',
    brand.businessType ? `Kind of business: ${brand.businessType}` : null,
    brand.businessDescription ? `About the business: ${brand.businessDescription}` : null,
    'People find pins by searching. Use the words someone would search for, in natural sentences, never a list of keywords.',
    `Title: a plain, specific headline under ${PINTEREST_LIMITS.title} characters.`,
    `Description: aim for under ${PINTEREST_SOFT_TARGET} characters. Never more than ${PINTEREST_LIMITS.description}.`,
    options.includeEmojis === false ? 'Use no emojis.' : 'Use at most one emoji, and none is fine.',
    options.includeHashtags === false
      ? 'Use no hashtags: return null in the hashtags field.'
      : 'Put no hashtags in the title or description: return 0 to 3 in the hashtags field.',
    'Write no web address: the pin carries its own link.',
    'Never invent facts, figures, names, prices, clients or results. If a detail is not in the brief, leave it out.',
    'Never use an em dash.',
    list('Do not mention', brand.bannedTopics),
    list('Never use these phrases', [...BANNED_PHRASES, ...brand.bannedPhrases]),
    'Output JSON matching the schema exactly, with no commentary.',
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');
}

/** The reply made safe to show: no markdown, em dash or banned wording; title cut to fit. */
export function tidyPinterestCopy(
  raw: PinterestCopyResponse,
  brand: BrandProfile,
  options: PinterestCopyOptions = {},
): { copy: PinterestCopyResponse; warnings: string[] } {
  const banned = [...BANNED_PHRASES, ...brand.bannedPhrases, ...brand.bannedTopics].filter((phrase) => phrase.trim());
  const clean = (value: string): string => replaceEmDashes(stripMarkdown(value ?? '')).trim();

  let body = removeBannedPhraseSentences(clean(raw.body), banned);
  const inBody = body.match(/(?<=^|\s)#[\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*/gu) ?? [];
  if (inBody.length) body = stripHashtagsFromBody(body);
  // The check at approval allows at most three emojis.
  let emojis = 0;
  const emojiLimit = options.includeEmojis === false ? 0 : 3;
  body = body.replace(/\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/gu, (emoji) =>
    (emojis += 1) <= emojiLimit ? emoji : '',
  );
  body = body.replace(/[^\S\n]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

  let title = stripHashtagsFromBody(clean(raw.title)).replace(/\s+/g, ' ').trim();
  if ([...title].length > PINTEREST_LIMITS.title) {
    const cut = [...title].slice(0, PINTEREST_LIMITS.title).join('');
    title = (cut.lastIndexOf(' ') > 0 ? cut.slice(0, cut.lastIndexOf(' ')) : cut).trim();
  }

  const hashtags =
    options.includeHashtags === false
      ? null
      : (normalizeHashtags([...(raw.hashtags ?? []), ...inBody], 'pinterest') ?? null);
  const warnings =
    body.length > PINTEREST_LIMITS.description
      ? [`Pinterest: the description is longer than ${PINTEREST_LIMITS.description} characters. Shorten it before scheduling.`]
      : [];
  return { copy: { title, body, hashtags }, warnings };
}

export async function generatePinterestCopy(options: {
  signal?: AbortSignal;
  brand: BrandProfile;
  userPrompt: string;
  temperature: number;
  accountId: string;
  includeHashtags?: boolean;
  includeEmojis?: boolean;
}): Promise<{ copy: PinterestCopyResponse; warnings: string[] }> {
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
            { role: 'system', content: buildPinterestSystemPrompt(options.brand, options) },
            { role: 'user', content: options.userPrompt },
          ],
          response_format: zodResponseFormat(PinterestCopySchema, 'pinterest_copy'),
        },
        { signal: controller.signal },
      ),
    );
    const parsed = completion.choices[0]?.message?.parsed;
    if (!parsed) throw new Error(AI_OWNER_MESSAGES.empty);
    return tidyPinterestCopy(parsed, options.brand, options);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(reasoning ? AI_OWNER_MESSAGES.timeoutLong : AI_OWNER_MESSAGES.timeout);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
