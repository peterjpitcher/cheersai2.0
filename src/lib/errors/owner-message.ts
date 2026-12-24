/**
 * Owners never see technical error text (tasks/SPEC-plain-error-messages.md).
 *
 * These errors carry a message written for owners (the brand is on hold,
 * owners only, the feature is off), so a server action may return it as it
 * is. Anything else gets the caller's plain fallback, and the caller logs the
 * detail. Matched by name, not instanceof, so a test that mocks the module
 * defining one of them still works.
 */
const OWNER_READABLE_ERRORS = new Set(['EntitlementError', 'OwnerRequiredError', 'FeatureUnavailableError', 'OwnerError', 'LinkInBioInputError', 'BrandSwitchedError']);

/** A failure with a message written for owners, so it may be shown as it is. */
export class OwnerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OwnerError';
  }
}

export function ownerMessage(error: unknown, fallback: string): string {
  return error instanceof Error && OWNER_READABLE_ERRORS.has(error.name) ? error.message : fallback;
}

/**
 * For a caller of an action that returns its refusals: hands back the success value, or throws the
 * reason as an OwnerError so the caller's own catch shows it.
 */
export function unwrapRefusal<T>(result: T | { error: string }): T {
  if (result && typeof result === 'object' && 'error' in result && typeof result.error === 'string') {
    throw new OwnerError(result.error);
  }
  return result as T;
}
