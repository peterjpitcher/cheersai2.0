/**
 * The company pages a signed-in member administers, with their names. Server
 * only.
 * https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role
 *
 * Names are read one page at a time: the Development tier does not allow
 * batch reads.
 */

import type { LinkedInOrganisationOption } from '@/lib/connections/linkedin-messages';
import { LINKEDIN_API_BASE, LINKEDIN_HTTP_TIMEOUT_MS, linkedInHeaders } from '@/lib/platform-send/linkedin/http';

const PAGE_SIZE = 10;
/** A stop against an endless "next" link. */
const MAX_PAGES = 5;

export type LinkedInListFailure = 'permission_denied' | 'unavailable' | 'failed';

export class LinkedInListError extends Error {
  constructor(
    public readonly kind: LinkedInListFailure,
    public readonly status: number | null,
  ) {
    super(`LinkedIn company pages: ${kind} (HTTP ${status ?? 'none'})`);
    this.name = 'LinkedInListError';
  }
}

export interface LinkedInAdministeredPages {
  organisations: LinkedInOrganisationOption[];
  /** The signed-in member, when LinkedIn says who it is. */
  memberUrn: string | null;
}

interface AclElement {
  role?: unknown;
  state?: unknown;
  organization?: unknown;
  /** Some LinkedIn samples use this name for the same field. */
  organizationTarget?: unknown;
  roleAssignee?: unknown;
}

async function get(path: string, accessToken: string): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(`${LINKEDIN_API_BASE}${path}`, {
      headers: linkedInHeaders(accessToken),
      signal: AbortSignal.timeout(LINKEDIN_HTTP_TIMEOUT_MS),
    });
  } catch {
    throw new LinkedInListError('unavailable', null);
  }
  if (!response.ok) {
    const { status } = response;
    if (status === 401 || status === 403) throw new LinkedInListError('permission_denied', status);
    throw new LinkedInListError(status === 429 || status >= 500 ? 'unavailable' : 'failed', status);
  }
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    throw new LinkedInListError('failed', response.status);
  }
}

export async function listAdministeredOrganisations(accessToken: string): Promise<LinkedInAdministeredPages> {
  const ids = new Set<string>();
  let memberUrn: string | null = null;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const json = await get(
      `/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&count=${PAGE_SIZE}&start=${page * PAGE_SIZE}`,
      accessToken,
    );
    const elements = Array.isArray(json.elements) ? (json.elements as AclElement[]) : [];
    for (const element of elements) {
      // Asked for in the query, and checked again here.
      if (element.role !== undefined && element.role !== 'ADMINISTRATOR') continue;
      if (element.state !== undefined && element.state !== 'APPROVED') continue;
      const target = element.organization ?? element.organizationTarget;
      const match = typeof target === 'string' ? /^urn:li:(?:organization|organizationBrand):(\d{1,20})$/.exec(target) : null;
      if (!match || !String(target).startsWith('urn:li:organization:')) continue;
      ids.add(match[1]);
      if (typeof element.roleAssignee === 'string') memberUrn = element.roleAssignee;
    }
    const links = (json.paging as { links?: Array<{ rel?: unknown }> } | undefined)?.links;
    const hasNext = Array.isArray(links) && links.some((link) => link?.rel === 'next');
    if (!hasNext && elements.length < PAGE_SIZE) break;
    if (!elements.length) break;
  }

  const organisations: LinkedInOrganisationOption[] = [];
  for (const id of ids) {
    const json = await get(`/organizations/${id}`, accessToken);
    const name = typeof json.localizedName === 'string' && json.localizedName.trim() ? json.localizedName.trim() : null;
    organisations.push({ urn: `urn:li:organization:${id}`, name: name ?? `Company page ${id}` });
  }

  return { organisations: organisations.sort((a, b) => a.name.localeCompare(b.name)), memberUrn };
}
