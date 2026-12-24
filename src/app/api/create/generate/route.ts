/**
 * POST /api/create/generate
 *
 * Writes or rewrites one post for the create wizard. A route handler rather
 * than a Server Action because the browser sends Server Actions one at a time,
 * which made a campaign take minutes.
 *
 * The account, brand and limits are all checked by the functions it calls.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { generateContent, regenerateWithModifier } from '@/app/actions/ai-generate';
import { MODIFIER_MAX_CHARS } from '@/lib/ai/limits';
import type { ContentBrief } from '@/features/create/schemas/content-schemas';
import { getCurrentUser } from '@/lib/auth/server';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('create-generate');

export const runtime = 'nodejs';
/** A post can take two model calls of up to a minute each. */
export const maxDuration = 180;

const bodySchema = z.object({
  contentId: z.string().min(1).max(100),
  brief: z.record(z.string(), z.unknown()),
  modifier: z.string().min(1).max(MODIFIER_MAX_CHARS).optional(),
  context: z
    .object({
      mediaIds: z.array(z.string().max(100)).max(20).optional(),
      scheduledAt: z.string().max(60).nullable().optional(),
      slotLabel: z.string().max(200).optional(),
      campaign: z.unknown().optional(),
      currentCopy: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
});

function fail(error: string, status: number): NextResponse {
  return NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const origin = request.headers.get('origin');
  if (origin && origin !== request.nextUrl.origin) return fail('This request was not accepted.', 403);

  try {
    // Checked here so a signed-out call gets an answer, not a redirect to a page.
    const user = await getCurrentUser();
    if (!user) return fail('You have been signed out. Sign in again, then try again.', 401);
    if (!user.activeAccountId) return fail('No brand is selected.', 403);

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return fail('We could not write this post. Refresh the page and try again.', 400);
    const { contentId, brief, modifier, context } = parsed.data;
    const input = { ...context, signal: request.signal } as Parameters<typeof generateContent>[2];

    const result = modifier
      ? await regenerateWithModifier(contentId, brief as unknown as ContentBrief, modifier, input)
      : await generateContent(contentId, brief as unknown as ContentBrief, input);
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    logger.error('generate failed', toLoggableError(error));
    return fail('We could not write the copy just now. Please try again.', 500);
  }
}
