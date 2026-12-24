/**
 * Which version of publish-queue this is. The function reports it on every run
 * and the publish-scheduler cron compares it with the one the app was built with.
 *
 * It is a hash of the function's source (this folder and ../_shared, not this
 * file). tests/publish-queue-version.test.ts fails when the source changes
 * without it, and prints the new value to put here.
 */
export const PUBLISH_QUEUE_VERSION = "30827b564694";
