/** The real sender fails a post, then the cron tells the owner, on one database. */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb, type Row } from './helpers/filtering-db';

vi.mock('https://esm.sh/@supabase/supabase-js@2', () => ({ createClient: vi.fn() }));
vi.mock('https://esm.sh/luxon@3.7.2', async () => await import('luxon'));
const publishToFacebook = vi.hoisted(() => vi.fn());
vi.mock('../supabase/functions/publish-queue/providers/facebook.ts', () => ({ publishToFacebook }));
vi.mock('../supabase/functions/publish-queue/providers/instagram.ts', () => ({ publishToInstagram: vi.fn() }));

const sendEmail = vi.hoisted(() => vi.fn());
const service = vi.hoisted(() => ({ client: undefined as unknown }));
const auth = vi.hoisted(() => vi.fn());
vi.mock('@/env', () => ({ env: { server: {}, client: { NEXT_PUBLIC_SITE_URL: 'https://app.test' } } }));
vi.mock('@/lib/email/resend', () => ({ sendEmail }));
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: auth }));
vi.mock('@/lib/supabase/service', () => ({
  createServiceSupabaseClient: () => service.client,
  tryCreateServiceSupabaseClient: () => service.client,
}));
vi.mock('@/lib/notifications/operator-alerts', () => ({ alertRepeatedPublishFailures: vi.fn().mockResolvedValue({}) }));

import { PublishQueueWorker, createDefaultConfig } from '../supabase/functions/publish-queue/worker';
import { GET } from '@/app/api/cron/notify-failures/route';
import { getFailedPublishCount } from '@/lib/planner/notifications';

class Worker extends PublishQueueWorker {
  protected async checkPublishHold(): Promise<null> {
    return null;
  }
}

beforeEach(() => {
  process.env.CRON_SECRET = 'test-secret';
  for (const method of ['error', 'warn', 'info'] as const) vi.spyOn(console, method).mockImplementation(() => {});
});

describe.each(['feed', 'story'])('a %s post Facebook refuses', (placement) => {
  it('gives one notice, one email and a failed count of one', async () => {
    const now = new Date().toISOString();
    const base: Row = { account_id: 'acc-1', updated_at: now };
    const db = filteringDb({
      publish_jobs: [{ ...base, id: 'job-1', content_item_id: 'c-1', variant_id: 'v-1', status: 'queued', attempt: 2, placement, next_attempt_at: now, resolved_at: null, error_code: null, provider_response: null }],
      content_items: [{ ...base, id: 'c-1', status: 'scheduled', deleted_at: null, platform: 'facebook', placement, scheduled_for: now, prompt_context: null, campaigns: null }],
      content_variants: [{ id: 'v-1', content_item_id: 'c-1', body: 'Quiz tonight', media_ids: [], updated_at: now }],
      social_connections: [{ ...base, id: 'conn-1', provider: 'facebook', status: 'active', access_token: 'token', metadata: { pageId: '1' } }],
      posting_defaults: [{ account_id: 'acc-1', banners_enabled: false }],
      accounts: [{ id: 'acc-1', email: 'owner@pub.test', display_name: 'Sam' }],
      notifications: [],
    });
    service.client = db.client;
    auth.mockResolvedValue({ accountId: 'acc-1', supabase: db.client });
    publishToFacebook.mockRejectedValue(new Error('Refused'));
    sendEmail.mockClear();

    await new Worker(createDefaultConfig(), db.client as never).processDueJobs('test');
    const cron = () => GET(new Request('http://localhost/api/cron/notify-failures', { headers: { 'x-cron-secret': 'test-secret' } }));
    await cron();
    await cron();

    expect(db.tables.notifications).toHaveLength(1);
    expect(sendEmail).toHaveBeenCalledOnce();
    expect(await getFailedPublishCount()).toBe(1);
  });
});
