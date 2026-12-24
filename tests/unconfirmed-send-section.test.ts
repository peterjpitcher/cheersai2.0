import { isValidElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { filteringDb } from './helpers/filtering-db';

const auth = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: auth }));
vi.mock('@/features/planner/unconfirmed-send-card', () => ({ UnconfirmedSendCard: () => null }));

import { UnconfirmedSendSection } from '@/features/planner/unconfirmed-send-section';

let db: ReturnType<typeof filteringDb>;
const section = (status = 'publishing') =>
  UnconfirmedSendSection({ contentId: 'content-1', platform: 'facebook', status });

beforeEach(() => {
  db = filteringDb({
    publish_jobs: [{ id: 'job-1', content_item_id: 'content-1', account_id: 'acc-1', status: 'uncertain', error_code: 'SEND_UNCONFIRMED' }],
  });
  auth.mockResolvedValue({ supabase: db.client, accountId: 'acc-1' });
});

describe('the "Did this post go out?" section', () => {
  it('asks only about a post waiting for an answer, for its own brand', async () => {
    expect(await section()).not.toBeNull();
    expect(await section('posted')).toBeNull();

    auth.mockResolvedValue({ supabase: db.client, accountId: 'acc-2' });
    expect(await section()).toBeNull();
  });

  it('does not offer to send again what the platform already accepted', async () => {
    const canSend = async () => ((await section()) as { props: { canSend: boolean } }).props.canSend;
    expect(await canSend()).toBe(true);

    db.tables.publish_jobs![0]!.provider_response = { send: { externalId: 'fb-1' } };
    expect(await canSend()).toBe(false);
  });

  it('shows an error, not nothing, when the job cannot be read', async () => {
    db.fail({ table: 'publish_jobs', operation: 'select' });
    const element = await section();

    expect(isValidElement(element) && (element.props as { role?: string }).role).toBe('alert');
  });
});
