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
import { raiseConnectionNotice } from '@/lib/notifications/connection-alerts';
import { verifyCronAuth } from '@/lib/security/cron-auth';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const logger = createLogger('connections');

async function pinterestConnections(
  db: ReturnType<typeof createServiceSupabaseClient>,
  statuses: string[],
): Promise<Array<{ id: string; account_id: string }>> {
  // Across every brand on purpose (a system job).
  const { data, error } = await db
    .from('social_connections')
    .select('id, account_id')
    .eq('provider', 'pinterest')
    .in('status', statuses);
  if (error) throw new Error(`Pinterest connections lookup failed: ${error.message}`);
  return (data ?? []) as Array<{ id: string; account_id: string }>;
}

async function handle(request: Request): Promise<NextResponse> {
  const auth = verifyCronAuth(request);
  if (!auth.authorised) {
    return NextResponse.json({ error: auth.errorMessage }, { status: auth.errorStatus ?? 401 });
  }

  try {
    const db = createServiceSupabaseClient();
    // A failed read here must not stop the renewal: it only costs the notice, and fails the run.
    const working = await pinterestConnections(db, ['active', 'expiring']).catch((error: unknown) => {
      logger.error('Pinterest connections could not be listed before renewal', toLoggableError(error));
      return null;
    });
    const summary = await refreshPinterestTokensDue({ db, client: pinterestClient() });
    // Those that were working before this run and are not now.
    let untold = 0;
    if (summary.reconnectNeeded > 0 && !working) untold = summary.reconnectNeeded;
    if (summary.reconnectNeeded > 0 && working) {
      const before = new Set(working.map((row) => row.id));
      for (const row of await pinterestConnections(db, ['needs_action'])) {
        if (!before.has(row.id)) continue;
        const told = await raiseConnectionNotice(db, { accountId: row.account_id, connectionId: row.id, provider: 'pinterest' });
        if (!told) untold += 1;
      }
    }
    // Counts only: no token.
    if (summary.checked > 0) logger.info('Pinterest token refresh run', { ...summary });
    return NextResponse.json(summary, { status: summary.failed > 0 || untold > 0 ? 500 : 200 });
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
