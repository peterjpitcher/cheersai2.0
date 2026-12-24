/**
 * A send whose outcome is unknown: Meta may or may not have the post. Such a
 * job is never sent again on its own; the owner says what happened.
 *
 * It is stored with status `uncertain`. Where the database does not allow that
 * status yet, it is stored as `failed` with the same error code, so both count.
 * Shared by the publish-queue function and the app.
 */

export const UNCONFIRMED_ERROR_CODE = "SEND_UNCONFIRMED";
/** The owner chose to leave an unconfirmed post as it is. */
export const UNCONFIRMED_LEFT_ERROR_CODE = "SEND_UNCONFIRMED_LEFT";

export const UNCONFIRMED_MESSAGE =
  "We could not confirm that this post went out. Check Facebook or Instagram, then say on the post whether it is there.";
export const UNCONFIRMED_LEFT_MESSAGE =
  "We could not confirm that this post went out, and it was left as it is. Check Facebook or Instagram before sending it again.";

export function isUnconfirmedJob(job: { status?: string | null; error_code?: string | null }): boolean {
  return job.status === "uncertain" || (job.status === "failed" && job.error_code === UNCONFIRMED_ERROR_CODE);
}
