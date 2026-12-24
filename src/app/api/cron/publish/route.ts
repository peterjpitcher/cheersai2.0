import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * DEPRECATED: scheduled posts are sent by /api/cron/publish-scheduler.
 * This route is kept as a tombstone to prevent 404s from old cron configurations.
 */
export async function GET(): Promise<NextResponse> {
  return NextResponse.json({
    deprecated: true,
    message: 'Use /api/cron/publish-scheduler for scheduled jobs.',
  }, { status: 410 });
}

export async function POST(): Promise<NextResponse> {
  return NextResponse.json({
    deprecated: true,
    message: 'Use /api/cron/publish-scheduler for scheduled jobs.',
  }, { status: 410 });
}
