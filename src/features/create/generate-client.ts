/**
 * The browser's way to have a post written: an ordinary request per post, so
 * several run at once. Always resolves; a failure comes back as `error`.
 */

import type { ContentBrief } from '@/features/create/schemas/content-schemas';
import type { PostprocessResult } from '@/lib/ai/postprocess';
import type { CampaignSlotPlan } from '@/lib/ai/slot-jobs';

export interface GenerationRequestContext {
  mediaIds?: string[];
  scheduledAt?: string | null;
  slotLabel?: string;
  campaign?: CampaignSlotPlan;
  currentCopy?: Partial<Record<string, string>>;
}

export interface GenerationResult {
  data?: PostprocessResult;
  error?: string;
}

const NO_ANSWER = 'We could not write the copy just now. Please try again.';

async function request(body: Record<string, unknown>): Promise<GenerationResult> {
  try {
    const response = await fetch('/api/create/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = (await response.json()) as GenerationResult;
    if (result.error) return { error: result.error };
    return response.ok && result.data ? { data: result.data } : { error: NO_ANSWER };
  } catch {
    return { error: NO_ANSWER };
  }
}

export function generateContent(
  contentId: string,
  brief: ContentBrief,
  context?: GenerationRequestContext,
): Promise<GenerationResult> {
  return request({ contentId, brief, context });
}

export function regenerateWithModifier(
  contentId: string,
  brief: ContentBrief,
  modifier: string,
  context?: GenerationRequestContext,
): Promise<GenerationResult> {
  return request({ contentId, brief, modifier, context });
}
