import { NATIONS_TEMPLATE_VERSION, nationsContentLinks } from '../../../supabase/functions/_shared/nations-content-contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { legacyTournamentContentIssue } from '../../../supabase/functions/publish-queue/tournament-freshness';
import type { SupabaseClient } from '@supabase/supabase-js';
import { encryptPayload } from '../../../src/lib/token-vault/crypto';
const ctx = { screening_template_version: NATIONS_TEMPLATE_VERSION, ...nationsContentLinks('f', '2026-11-07'), source: 'tournament', tournament_id: 't', tournament_fixture_id: 'f', tournament_updated_at: 'updated', screening_revision: 3, screening_hours_fingerprint: 'fp' };
function database(revision = 3, changes: Record<string, unknown> = {}, baseUrl = 'https://management.example.test'): SupabaseClient {
  const rows: Record<string, unknown> = {
    tournaments: { id: 't', sport: 'rugby_union', status: 'active', updated_at: 'updated' },
    tournament_fixtures: { content_revision: revision, screening_decision: 'confirmed', broadcast_decision: 'confirmed', teams_confirmed: true, planned_end_at: '2026-11-07T14:00:00Z', kick_off_at: '2026-11-07T12:00:00Z', match_state: 'scheduled', broadcast_checked_at: '2026-09-05T09:00:00Z', screening_confirmed_at: '2026-09-05T09:00:00Z', ...changes },
    management_app_connections: { base_url: baseUrl, api_key: 'test-key', enabled: true },
  };
  return { from: (table: string) => { const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: rows[table], error: null }) }; return chain; } } as unknown as SupabaseClient;
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
describe('legacy screening delivery gate', () => {
  it('allows only unchanged current hours', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-06T12:00:00Z'));
    const fetch = vi.fn().mockImplementation(async () => Response.json({ success: true, data: { schemaVersion: 1, timezone: 'Europe/London', days: [{ date: '2026-11-07', state: 'open', fingerprint: 'fp', bar: { startAt: '2026-11-07T12:00:00Z', endAt: '2026-11-07T22:00:00Z' } }] } }));
    vi.stubGlobal('fetch', fetch);
    expect(await legacyTournamentContentIssue(database(), 'a', ctx)).toBeNull();
    expect(String(fetch.mock.calls[0][0])).toContain('dates=2026-11-07');
    expect(await legacyTournamentContentIssue(database(), 'a', { ...ctx, screening_hours_fingerprint: 'old' })).toContain('times changed');
  });
  it.each([
    'https://elsewhere.example', 'http://management.example.test', 'https://management.example.test:8443',
    'https://user:pass@management.example.test', 'https://management.example.test.elsewhere.example',
  ])('holds the post and sends no key when the address is %s', async baseUrl => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-06T12:00:00Z'));
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    expect(await legacyTournamentContentIssue(database(3, {}, baseUrl), 'a', ctx)).toContain('Management connection invalid');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('blocks changed facts before any hours request', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-06T12:00:00Z'));
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    expect(await legacyTournamentContentIssue(database(4), 'a', ctx)).toContain('Screening changed');
    expect(fetch).not.toHaveBeenCalled();
  });
});

it.each([
  { screening_template_version: undefined }, { screening_template_version: 'old' },
  { ctaUrl: 'https://unapproved.example/checkout' }, { linkInBioUrl: 'javascript:alert(1)' },
  { booking_url: 'https://www.the-anchor.pub/book-table?fixture_id=other' },
])('blocks an unapproved content contract before fetching hours: %j', async change => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-06T12:00:00Z'));
  const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
  expect(await legacyTournamentContentIssue(database(), 'a', { ...ctx, ...change })).toMatch(/template|destination/);
  expect(fetch).not.toHaveBeenCalled();
});


describe('legacy owner-approved terrestrial delivery', () => {
  const approval = { showing: true, screening_decision: 'unconfirmed', planned_end_at: null, linear_channel: null, screen_label: null };
  function stubHours(state = 'open', start = '12:00', end = '22:00') {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ success: true, data: { schemaVersion: 1, timezone: 'Europe/London', days: [{ date: '2026-11-07', state, fingerprint: 'fp', bar: state === 'open' ? { startAt: `2026-11-07T${start}:00Z`, endAt: `2026-11-07T${end}:00Z` } : null }] } })));
  }
  it('allows approved terrestrial games without assigned channel, screen or match end', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-06T12:00:00Z')); stubHours();
    expect(await legacyTournamentContentIssue(database(3, approval), 'a', ctx)).toBeNull();
  });
  it.each([
    { broadcast_checked_at: null }, { screening_confirmed_at: null },
    { broadcast_decision: 'not_linear' }, { screening_decision: 'not_showing' },
    { match_state: 'finished' }, { match_state: 'cancelled' }, { showing: false },
  ])('blocks invalid approval before delivery %j', async change => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-06T12:00:00Z')); stubHours();
    expect(await legacyTournamentContentIssue(database(3, { ...approval, ...change }), 'a', ctx)).not.toBeNull();
  });
  it.each(['closed', 'unknown'])('blocks %s hours', async state => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-06T12:00:00Z')); stubHours(state);
    expect(await legacyTournamentContentIssue(database(3, approval), 'a', ctx)).not.toBeNull();
  });
  it('blocks after the normal closing time even before the planning window ends', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-07T22:00:00Z')); stubHours();
    expect(await legacyTournamentContentIssue(database(3, { ...approval, kick_off_at: '2026-11-07T20:10:00Z' }), 'a', ctx)).not.toBeNull();
  });
  it('blocks a game with no overlap with opening hours', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-06T12:00:00Z')); stubHours('open', '15:00');
    expect(await legacyTournamentContentIssue(database(3, approval), 'a', ctx)).not.toBeNull();
  });
});

describe('match-day round-up delivery gate', () => {
  const game = { content_revision: 3, showing: true, screening_decision: 'unconfirmed', broadcast_decision: 'confirmed', teams_confirmed: true, planned_end_at: null, kick_off_at: '2026-11-07T12:00:00Z', match_state: 'scheduled', broadcast_checked_at: '2026-09-05T09:00:00Z', screening_confirmed_at: '2026-09-05T09:00:00Z', booking_url: null };
  const roundupCtx = { ...ctx, roundup_fixture_ids: ['f', 'g'], roundup_revisions: { f: 3, g: 7 } };
  function roundupDatabase(fixtures: Record<string, Record<string, unknown>>): SupabaseClient {
    const rows: Record<string, unknown> = {
      tournaments: { id: 't', sport: 'rugby_union', status: 'active', updated_at: 'updated' },
      management_app_connections: { base_url: 'https://management.example.test', api_key: 'test-key', enabled: true },
    };
    return { from: (table: string) => {
      let id: unknown;
      const chain = {
        select: () => chain,
        eq: (column: string, value: unknown) => { if (column === 'id') id = value; return chain; },
        maybeSingle: async () => ({ data: table === 'tournament_fixtures' ? fixtures[String(id)] ?? null : rows[table], error: null }),
      };
      return chain;
    } } as unknown as SupabaseClient;
  }
  function stubHours() {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ success: true, data: { schemaVersion: 1, timezone: 'Europe/London', days: [{ date: '2026-11-07', state: 'open', fingerprint: 'fp', bar: { startAt: '2026-11-07T12:00:00Z', endAt: '2026-11-07T22:00:00Z' } }] } })));
  }

  it('passes when every listed game still passes', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-04T12:00:00Z')); stubHours();
    const db = roundupDatabase({ f: game, g: { ...game, content_revision: 7, kick_off_at: '2026-11-07T15:00:00Z' } });
    expect(await legacyTournamentContentIssue(db, 'a', roundupCtx)).toBeNull();
  });

  it.each([
    ['a changed game', { content_revision: 8 }],
    ['a hidden game', { screening_decision: 'not_showing' }],
    ['a cancelled game', { match_state: 'cancelled' }],
    ['a game moved to another day', { kick_off_at: '2026-11-08T15:00:00Z' }],
  ])('holds the whole post for %s', async (_label, change) => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-04T12:00:00Z')); stubHours();
    const db = roundupDatabase({ f: game, g: { ...game, content_revision: 7, kick_off_at: '2026-11-07T15:00:00Z', ...change } });
    expect(await legacyTournamentContentIssue(db, 'a', roundupCtx)).toContain('Screening changed');
  });

  it('holds the post when a listed game no longer exists', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-04T12:00:00Z')); stubHours();
    expect(await legacyTournamentContentIssue(roundupDatabase({ f: game }), 'a', roundupCtx)).toContain('Screening changed');
  });
});

describe('the management key in the delivery gate', () => {
  const vaultKey = 'ab'.repeat(32);
  const key = 'sentinel-edge-key';
  const encrypted = JSON.stringify(encryptPayload(key, Buffer.from(vaultKey, 'hex'), 1));

  function gate(connection: Record<string, unknown>, envVaultKey = vaultKey) {
    vi.stubGlobal('Deno', { env: { get: (name: string) => ({ TOKEN_VAULT_KEY: envVaultKey, MANAGEMENT_APP_ALLOWED_ORIGINS: 'https://management.example.test' })[name] } });
    const send = vi.fn().mockResolvedValue({ ok: false });
    vi.stubGlobal('fetch', send);
    const rows = database();
    const db = { from: (table: string) => table === 'management_app_connections'
      ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { base_url: 'https://management.example.test', enabled: true, ...connection }, error: null }) }) }) }
      : rows.from(table) } as unknown as SupabaseClient;
    return { send, result: legacyTournamentContentIssue(db, 'a', ctx) };
  }

  it.each([
    ['the encrypted column only', { api_key: '', api_key_encrypted: encrypted }],
    ['both columns, the encrypted one first', { api_key: 'older-key', api_key_encrypted: encrypted }],
    ['the plain column only', { api_key: key, api_key_encrypted: null }],
  ])('sends the key from %s', async (_name, connection) => {
    const { send, result } = gate(connection);
    await result;
    expect(send).toHaveBeenCalledWith(expect.any(URL), expect.objectContaining({ headers: { 'X-API-Key': key } }));
  });

  it.each([
    ['is not a payload', key, vaultKey],
    ['was encrypted with another key', encrypted, 'cd'.repeat(32)],
    ['cannot be read without a vault key', encrypted, ''],
  ])('holds the post when the stored value %s, without logging it', async (_name, value, envVaultKey) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { send, result } = gate({ api_key: key, api_key_encrypted: value }, envVaultKey);
    expect(await result).toBe('Management app key could not be read. Review required.');
    expect(send).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain(key);
    log.mockRestore();
  });
});
