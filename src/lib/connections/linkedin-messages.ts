/**
 * LinkedIn connection: constants and what an owner sees when it fails
 * (tasks/SPEC-linkedin-pinterest-and-new-brands.md, Piece 3). Plain words only;
 * the technical detail goes to the log. Pure and browser-safe.
 */

/** The provider key in social_connections, oauth_states and the callback URL. */
export const LINKEDIN_PROVIDER = 'linkedin' as const;

/**
 * The two scopes asked for, and no others. w_organization_social posts and
 * uploads images as a company page. rw_organization_admin is what lists the
 * pages a member administers and reads their names: the Community Management
 * product does not offer the read-only r_organization_admin.
 */
export const LINKEDIN_POST_SCOPE = 'w_organization_social';
export const LINKEDIN_SCOPES: readonly string[] = [LINKEDIN_POST_SCOPE, 'rw_organization_admin'];

/** Where the owner picks a company page. Also the marker on a pending choice row. */
export const LINKEDIN_ORGANISATION_CHOICE_PATH = '/connections/choose-organisation';

export const LINKEDIN_ORGANISATION_URN_PATTERN = /^urn:li:organization:\d{1,20}$/;

export const LINKEDIN_CONNECT_MESSAGES = {
  notAvailable: 'LinkedIn posting is not switched on for this brand.',
  notSetUp: 'The LinkedIn connection is not set up yet.',
  cancelled: 'The LinkedIn sign-in was cancelled or did not finish. Nothing was saved. Please click Connect again.',
  loginFailed: 'LinkedIn did not finish the sign-in. Nothing was saved. Please click Connect again.',
  permissionDenied:
    'LinkedIn did not give CheersAI permission to post for your company page. Nothing was saved. Please click Connect again and allow access when LinkedIn asks.',
  unavailable:
    'LinkedIn is not responding at the moment, so your company pages could not be listed. Nothing was saved. Please try again in a few minutes.',
  listFailed:
    'We could not list your LinkedIn company pages. Nothing was saved. Please try again, and contact Cheers support if it keeps happening.',
  noOrganisations:
    'The LinkedIn member you signed in as is not an admin of any company page. Nothing was saved. Sign in as an admin of the page you want to post to.',
  choiceSaveFailed: 'We could not save your list of company pages. Nothing was saved. Please click Connect again.',
} as const;

export type LinkedInChoiceFailure = 'not_found' | 'invalid' | 'forbidden' | 'used' | 'expired' | 'lookup_failed';

export const LINKEDIN_CHOICE_FAILURE_MESSAGES: Record<LinkedInChoiceFailure, string> = {
  not_found: 'We could not find that sign-in. Start again from the Connections screen.',
  invalid: 'We could not read that sign-in. Start again from the Connections screen.',
  forbidden: 'This sign-in was started by someone else. Start again from the Connections screen.',
  used: 'This sign-in has already been used. Start again from the Connections screen.',
  expired: 'This sign-in ran out of time. Start again from the Connections screen.',
  lookup_failed: 'We could not load your company pages just now. Please refresh in a moment.',
};

export interface LinkedInOrganisationOption {
  urn: string;
  name: string;
}

/** What the chooser screen is given: names and the random reference, never a token. */
export type LinkedInOrganisationChooserState =
  | { kind: 'choose'; token: string; options: Array<LinkedInOrganisationOption & { connectedNow: boolean }> }
  | { kind: 'unavailable'; message: string };
