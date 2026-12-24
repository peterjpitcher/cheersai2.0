import { OwnerError } from '@/lib/errors/owner-message';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('campaign-writes');

/**
 * supabase-js reports a failed write in `error` rather than throwing, and an update that
 * matched no row is not an error at all. A write that records what Meta holds must be neither.
 */
export async function mustWrite(
  query: PromiseLike<{ data: unknown; error: { message: string } | null }>,
  what: string,
): Promise<void> {
  const { data, error } = await query;
  if (error) {
    logger.error(`could not save ${what}`, toLoggableError(error));
    throw new OwnerError(`Could not save ${what}.`);
  }
  if (!Array.isArray(data) || data.length === 0) {
    logger.error(`could not save ${what}: no row matched`);
    throw new OwnerError(`Could not save ${what}: nothing was updated.`);
  }
}
