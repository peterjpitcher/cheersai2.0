/**
 * Pinterest is switched on per brand (accounts.pinterest_enabled), so every
 * Pinterest path checks the brand's switch on the server and fails closed.
 */

interface FeatureHolder {
  features?: { pinterest?: boolean } | null;
}

export function activeBrandHasPinterest(ctx: FeatureHolder): boolean {
  return ctx.features?.pinterest === true;
}

export function brandHasPinterest(
  ctx: { brands: Array<{ accountId: string; features?: { pinterest?: boolean } | null }> },
  accountId: string,
): boolean {
  return ctx.brands.find((candidate) => candidate.accountId === accountId)?.features?.pinterest === true;
}
