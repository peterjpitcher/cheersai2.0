import { unstable_rethrow } from 'next/navigation';

import { assertOwner, OwnerRequiredError } from '@/lib/auth/roles';
import type { AuthContext } from '@/lib/auth/types';
import type { Capability } from '@/lib/billing/entitlement';
import { assertEntitled, EntitlementError } from '@/lib/billing/entitlement-server';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('paid-ads');

/**
 * The owner and billing checks for paid ads, returned as a message: an error thrown by a
 * server action reaches the browser with its wording removed. A check that cannot run
 * refuses the action. Stopping spend (pause, delete) takes no billing capability.
 */
export async function refusePaidAction(
  ctx: AuthContext,
  options: { owner?: boolean; capability?: Capability },
): Promise<string | null> {
  try {
    if (options.owner) assertOwner(ctx);
    if (options.capability) await assertEntitled(ctx, options.capability);
    return null;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof OwnerRequiredError || error instanceof EntitlementError) return error.message;
    logger.error('permission check failed', toLoggableError(error));
    return 'Your permission could not be checked, so nothing was changed. Try again.';
  }
}
