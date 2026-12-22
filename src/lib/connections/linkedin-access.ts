/**
 * LinkedIn is switched on per brand (accounts.linkedin_enabled), so every
 * LinkedIn path checks the brand's switch on the server and fails closed.
 */

interface FeatureHolder {
  features?: { linkedin?: boolean } | null;
}

export function activeBrandHasLinkedIn(ctx: FeatureHolder): boolean {
  return ctx.features?.linkedin === true;
}

export function brandHasLinkedIn(
  ctx: { brands: Array<{ accountId: string; features?: { linkedin?: boolean } | null }> },
  accountId: string,
): boolean {
  return ctx.brands.find((candidate) => candidate.accountId === accountId)?.features?.linkedin === true;
}
