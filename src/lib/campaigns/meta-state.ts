/**
 * Stopping a campaign on Meta and proving that it stopped. Nothing here counts as stopped
 * until Meta says so on a separate read.
 */
import {
  fetchMetaAdAccountSpendStatus,
  MetaApiError,
  pauseMetaObject,
  readMetaObjectStatus,
} from '@/lib/meta/marketing';

/** Configured statuses under which Meta cannot deliver. */
const STOPPED_STATUSES = new Set(['PAUSED', 'ARCHIVED', 'DELETED']);

export type MetaStopResult =
  | { stopped: true; gone: boolean }
  | { stopped: false; reason: string };

/** Meta's "object does not exist" answer. It gives the same one when access has been lost. */
export function isMetaObjectMissing(error: unknown): boolean {
  if (!(error instanceof MetaApiError)) return false;
  return error.code === 100 && (error.subcode === 33 || /does not exist/i.test(error.message));
}

/**
 * True when a missing object can be believed: the same token still reads the ad account, so
 * the answer is not simply a lost permission.
 */
async function canStillReadAdAccount(adAccountId: string | null, accessToken: string): Promise<boolean> {
  if (!adAccountId) return false;
  try {
    const account = await fetchMetaAdAccountSpendStatus(adAccountId, accessToken);
    return account.accountStatus !== null;
  } catch {
    return false;
  }
}

export async function stopOnMeta(
  metaObjectId: string,
  accessToken: string,
  adAccountId: string | null,
): Promise<MetaStopResult> {
  let pauseError: unknown = null;
  try {
    await pauseMetaObject(metaObjectId, accessToken);
  } catch (error) {
    // The read below decides: a pause that errored may still have worked.
    pauseError = error;
  }

  try {
    const { status } = await readMetaObjectStatus(metaObjectId, accessToken);
    if (status && STOPPED_STATUSES.has(status.toUpperCase())) {
      return { stopped: true, gone: status.toUpperCase() === 'DELETED' };
    }
    return {
      stopped: false,
      reason: pauseError instanceof Error ? pauseError.message : `Meta still reports it as ${status ?? 'unknown'}.`,
    };
  } catch (readError) {
    if (isMetaObjectMissing(readError) && (await canStillReadAdAccount(adAccountId, accessToken))) {
      return { stopped: true, gone: true };
    }
    const cause = pauseError ?? readError;
    return { stopped: false, reason: cause instanceof Error ? cause.message : 'Meta could not be reached.' };
  }
}
