import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { filteringDb } from '../../helpers/filtering-db';

const service = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/auth/server', () => ({ requireAuthContext: async () => ({ accountId: 'acc-1' }) }));
vi.mock('@/lib/supabase/service', () => ({ createServiceSupabaseClient: () => service.client }));

import { SendStatusNotice } from '@/features/planner/send-status-notice';

describe('SendStatusNotice', () => {
  it.each([['facebook', 'publish_jobs'], ['linkedin', 'platform_send_jobs']])(
    'says it could not check when the %s job cannot be read',
    async (platform, table) => {
      const db = filteringDb({});
      db.fail({ table, operation: 'select' });
      service.client = db.client;
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const node = await SendStatusNotice({ contentId: 'c-1', platform, placement: 'feed', lastError: null });

      expect(node && renderToStaticMarkup(node)).toContain('We could not check whether this post is on hold or being retried.');
    },
  );
});
