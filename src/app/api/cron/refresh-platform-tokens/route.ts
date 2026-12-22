/**
 * Daily renewal of Pinterest tokens. An access token lasts 30 days and a refresh
 * token 60, so a brand that posts nothing for two months would otherwise lose
 * its connection. LinkedIn tokens are renewed when used and need no job.
 */

import { NextResponse } from 'next/server';

import { pinterestClient } from '@/lib/connections/pinterest-config';
import { refreshPinterestTokensDue } from '@/lib/connections/pinterest-token';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import { verifyCronAuth } from '@/lib/security/cron-auth';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const logger = createLogger('connections');

async function handle(request: Request): Promise<NextResponse> {
  const auth = verifyCronAuth(request);
  if (!auth.authorised) {
    return NextResponse.json({ error: auth.errorMessage }, { status: auth.errorStatus ?? 401 });
  }

  try {
    const summary = await refreshPinterestTokensDue({ db: createServiceSupabaseClient(), client: pinterestClient() });
    // Counts only: no token.
    if (summary.checked > 0) logger.info('Pinterest token refresh run', { ...summary });
    return NextResponse.json(summary, { status: summary.failed > 0 ? 500 : 200 });
  } catch (error) {
    logger.error('Pinterest token refresh run failed', toLoggableError(error));
    return NextResponse.json({ error: 'Token refresh run failed' }, { status: 500 });
  }
}

export async function GET(request: Request): Promise<NextResponse> {
  return handle(request);
}

export async function POST(request: Request): Promise<NextResponse> {
  return handle(request);
}
