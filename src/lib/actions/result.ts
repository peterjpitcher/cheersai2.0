import { unstable_rethrow } from 'next/navigation';
import { ZodError } from 'zod';

import { ownerMessage } from '@/lib/errors/owner-message';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

/**
 * The one shape a server action returns: success with its values, or a sentence
 * the owner can read. An action never throws to tell the owner something,
 * because production replaces a thrown message with a generic one.
 */
export interface ActionFailure {
  success: false;
  error: string;
}

export type ActionResult<T extends object = object> = ({ success: true; error?: undefined } & T) | ActionFailure;

const logger = createLogger('action');

/**
 * Turn a throw into a failure result: the detail goes to the log, the owner gets
 * plain words. A refused input or a refusal written for owners is expected, so
 * it is logged as a warning; anything else is an error and reaches Sentry.
 * Next.js redirects and not-found are passed on.
 */
export function actionFailure(error: unknown, context: string, fallback: string): ActionFailure {
  unstable_rethrow(error);
  const refused = error instanceof ZodError ? (error.issues[0]?.message ?? fallback) : ownerMessage(error, '');
  if (refused) {
    logger.warn(context, { refused });
    return { success: false, error: refused };
  }
  logger.error(context, toLoggableError(error));
  return { success: false, error: fallback };
}

/** Run an action body so that an unexpected throw becomes a failure result. */
export async function runAction<T extends object = object>(
  context: string,
  fallback: string,
  body: () => Promise<ActionResult<T>>,
): Promise<ActionResult<T>> {
  try {
    return await body();
  } catch (error) {
    return actionFailure(error, context, fallback);
  }
}
