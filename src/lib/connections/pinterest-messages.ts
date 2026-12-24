/**
 * Pinterest connection: constants and what an owner sees when it fails
 * (tasks/SPEC-linkedin-pinterest-and-new-brands.md, Piece 5). Plain words only;
 * the technical detail goes to the log. Pure and browser-safe: no env, no
 * database.
 */

/** The provider key in social_connections, oauth_states and the callback URL. */
export const PINTEREST_PROVIDER = 'pinterest' as const;

/**
 * Pinterest lists all four board and pin scopes for creating and deleting a
 * pin; user_accounts:read gives the account name. Secret boards are not used.
 */
export const PINTEREST_SCOPES = [
  'boards:read',
  'boards:write',
  'pins:read',
  'pins:write',
  'user_accounts:read',
] as const;

/** Where the owner picks a default board. Also the marker on a pending choice row. */
export const PINTEREST_BOARD_CHOICE_PATH = '/connections/choose-board';

export const PINTEREST_CONNECT_MESSAGES = {
  notAvailable: 'Pinterest is not switched on for this brand.',
  notSetUp: 'Pinterest posting is not set up.',
  cancelled: 'The Pinterest sign-in was cancelled or did not finish. Nothing was saved. Please click Connect again.',
  loginFailed: 'Pinterest did not finish the sign-in. Nothing was saved. Please click Connect again.',
  noRefreshToken:
    'Pinterest did not give CheersAI ongoing access, so nothing was saved. Please click Connect again and allow access when Pinterest asks.',
  permissionDenied:
    'Pinterest did not give CheersAI permission to see your boards. Nothing was saved. Please click Connect again and allow access when Pinterest asks.',
  unavailable:
    'Pinterest is not responding at the moment, so your boards could not be listed. Nothing was saved. Please try again in a few minutes.',
  listFailed:
    'We could not list your Pinterest boards. Nothing was saved. Please try again, and contact Cheers support if it keeps happening.',
  noBoards:
    'This Pinterest account has no public boards. Nothing was saved. Make a board on Pinterest, then click Connect again.',
  choiceSaveFailed: 'We could not save your list of boards. Nothing was saved. Please click Connect again.',
} as const;

const NOT_FOUND = 'We could not find this choice. Start again from the Connections screen.';

/** What the board chooser screen is given. Never holds a token. */
export type PinterestBoardChooserState =
  | { kind: 'unavailable'; message: string }
  | {
      kind: 'choose';
      token: string;
      /** Not every board could be listed. */
      incomplete: boolean;
      options: Array<{ id: string; name: string; connectedNow: boolean }>;
    };

/** Keyed by PinterestBoardChoiceFailure in ./pinterest-choice.ts. */
export const PINTEREST_BOARD_CHOICE_FAILURE_MESSAGES = {
  not_found: NOT_FOUND,
  invalid: NOT_FOUND,
  forbidden: NOT_FOUND,
  lookup_failed: 'We could not load this choice. Please try again in a minute.',
  used: 'This choice has already been used. If Pinterest is not connected yet, start again from the Connections screen.',
  expired: 'This choice has expired. Start again from the Connections screen.',
} as const;

export const PINTEREST_SAVE_RACED_MESSAGE =
  "This Pinterest connection was being changed in another window at the same time, so it was not saved. Please click Connect again.";
