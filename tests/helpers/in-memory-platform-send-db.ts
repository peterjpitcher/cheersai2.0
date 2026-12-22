import { randomUUID } from 'node:crypto';

import { GOOGLE_POSTS_SCHEMA, InMemoryGooglePostsDb } from './in-memory-google-posts-db';

/**
 * The in-memory database of the Google tests, with the tables and checks the
 * LinkedIn and Pinterest sender needs. platform_send_jobs mirrors
 * supabase/migrations/20261222153026_platform_send_jobs.sql.
 */

type TableSpec = (typeof GOOGLE_POSTS_SCHEMA)[string];

const now = (): string => new Date().toISOString();
const isNull = (value: unknown): boolean => value === null || value === undefined;
const columns = (names: string[]): TableSpec['columns'] => Object.fromEntries(names.map((name) => [name, {}]));

const SCHEMA: Record<string, TableSpec> = {
  accounts: {
    columns: {
      ...GOOGLE_POSTS_SCHEMA.accounts.columns,
      linkedin_enabled: { notNull: true, default: () => false },
      pinterest_enabled: { notNull: true, default: () => false },
      archived_at: {},
      billing_override: {},
    },
    primaryKey: ['id'],
  },
  social_connections: {
    ...GOOGLE_POSTS_SCHEMA.social_connections,
    checks: [
      { name: 'social_connections_status_check', test: (r) => ['active', 'expiring', 'needs_action'].includes(String(r.status)) },
      {
        name: 'social_connections_provider_check',
        test: (r) => ['facebook', 'instagram', 'gbp', 'linkedin', 'pinterest'].includes(String(r.provider)),
      },
    ],
  },
  content_variants: {
    ...GOOGLE_POSTS_SCHEMA.content_variants,
    columns: { ...GOOGLE_POSTS_SCHEMA.content_variants.columns, preview_data: {} },
  },
  media_assets: {
    ...GOOGLE_POSTS_SCHEMA.media_assets,
    columns: { ...GOOGLE_POSTS_SCHEMA.media_assets.columns, aspect_class: { default: () => 'square' } },
  },
  app_flags: { columns: { name: { notNull: true }, enabled: { notNull: true } }, primaryKey: ['name'] },
  subscriptions: {
    columns: columns(['account_id', 'status', 'current_period_start', 'current_period_end', 'stripe_state_at']),
    primaryKey: ['account_id'],
  },
  platform_send_jobs: {
    columns: {
      id: { notNull: true, default: () => randomUUID() },
      account_id: { notNull: true },
      content_item_id: { notNull: true },
      platform: { notNull: true },
      state: { notNull: true, default: () => 'pending' },
      hold_reason: {},
      scheduled_for: { notNull: true },
      attempts: { notNull: true, default: () => 0 },
      next_attempt_at: {},
      claimed_at: {},
      sent_at: {},
      platform_post_id: {},
      platform_post_url: {},
      last_error: {},
      error_code: {},
      created_at: { notNull: true, default: now },
      updated_at: { notNull: true, default: now },
    },
    primaryKey: ['id'],
    unique: [{ name: 'platform_send_jobs_content_item_key', columns: ['content_item_id'] }],
    checks: [
      { name: 'platform_send_jobs_platform_check', test: (r) => ['linkedin', 'pinterest'].includes(String(r.platform)) },
      {
        name: 'platform_send_jobs_state_check',
        test: (r) => !isNull(r.state) && ['pending', 'sending', 'sent', 'failed', 'uncertain', 'held'].includes(String(r.state)),
      },
    ],
    foreignKeys: [
      { column: 'account_id', table: 'accounts', references: 'id' },
      { column: 'content_item_id', table: 'content_items', references: 'id' },
    ],
  },
};

export class InMemoryPlatformSendDb extends InMemoryGooglePostsDb {
  constructor() {
    super();
    for (const table of Object.keys(SCHEMA)) this.tables[table] ??= [];
  }

  override spec(table: string): TableSpec {
    return SCHEMA[table] ?? super.spec(table);
  }
}
