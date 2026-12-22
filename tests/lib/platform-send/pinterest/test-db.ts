import { CONNECTIONS_SCHEMA, InMemoryConnectionsDb } from '../../../helpers/in-memory-connections-db';

/** The connections database of the Google tests, also allowing provider `pinterest`. */

const PROVIDERS = ['facebook', 'instagram', 'gbp', 'linkedin', 'pinterest'];

export class InMemoryPinterestDb extends InMemoryConnectionsDb {
  override spec(table: string): (typeof CONNECTIONS_SCHEMA)[string] {
    const spec = super.spec(table);
    if (!spec.columns.provider) return spec;
    return { ...spec, columns: { ...spec.columns, provider: { ...spec.columns.provider, check: PROVIDERS } } };
  }
}

export const ACCOUNT = '11111111-1111-4111-8111-111111111111';
export const OTHER_ACCOUNT = '22222222-2222-4222-8222-222222222222';
export const CONNECTION = '33333333-3333-4333-8333-333333333333';
export const OTHER_CONNECTION = '44444444-4444-4444-8444-444444444444';
export const USER = '55555555-5555-4555-8555-555555555555';

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}
