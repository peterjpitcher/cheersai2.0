import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth/server';

/**
 * Which brand is active now, so an open tab can tell that the screen it is
 * showing belongs to another one (src/components/providers/brand-guard.tsx).
 */
export const dynamic = 'force-dynamic';

export async function GET(): Promise<NextResponse> {
  const user = await getCurrentUser();
  return NextResponse.json(
    { accountId: user?.activeAccountId ?? null },
    { status: user ? 200 : 401, headers: { 'Cache-Control': 'no-store' } },
  );
}
