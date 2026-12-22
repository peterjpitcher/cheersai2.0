import { afterEach, describe, expect, it, vi } from 'vitest';

import { listAdministeredOrganisations } from '@/lib/connections/linkedin-organisations';

afterEach(() => vi.unstubAllGlobals());

describe('listAdministeredOrganisations', () => {
  it('returns the approved company pages with their names', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('organizationAcls')) {
        return Response.json({
          elements: [
            { role: 'ADMINISTRATOR', state: 'APPROVED', organization: 'urn:li:organization:2', roleAssignee: 'urn:li:person:a' },
            { role: 'ADMINISTRATOR', state: 'REVOKED', organization: 'urn:li:organization:3' },
          ],
        });
      }
      return Response.json({ localizedName: 'Orange Jelly' });
    });
    vi.stubGlobal('fetch', fetchMock);

    expect(await listAdministeredOrganisations('token')).toEqual({
      organisations: [{ urn: 'urn:li:organization:2', name: 'Orange Jelly' }],
      memberUrn: 'urn:li:person:a',
    });
  });

  it.each([
    [403, 'permission_denied'],
    [429, 'unavailable'],
    [400, 'failed'],
  ])('names a %s', async (status, kind) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status })));
    await expect(listAdministeredOrganisations('token')).rejects.toMatchObject({ kind });
  });
});
