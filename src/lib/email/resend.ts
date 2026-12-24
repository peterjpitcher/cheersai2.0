import { Resend } from "resend";

import { env } from "@/env";
import { createLogger } from '@/lib/logging';

const logger = createLogger('sendEmail');

const SEND_TIMEOUT_MS = 8_000;

/**
 * Send a transactional email via Resend.
 *
 * Silently skips (with a console warning) if RESEND_API_KEY or RESEND_FROM are
 * not configured — this prevents cron jobs from hard-failing in environments
 * where email is not set up (e.g. local dev without secrets).
 *
 * Pass `required: true` when the email is the only way the user can continue
 * (invites, password resets): it then throws instead of skipping, so the
 * caller can fail closed and tell the user.
 */
export async function sendEmail(options: {
  to: string;
  subject: string;
  html: string;
  required?: boolean;
  /** Makes a repeat of the same send harmless for a day. */
  idempotencyKey?: string;
}): Promise<void> {
  const apiKey = env.server.RESEND_API_KEY;
  const from = env.server.RESEND_FROM;

  if (!apiKey || !from) {
    if (options.required) {
      throw new Error('Email is not configured (RESEND_API_KEY or RESEND_FROM missing).');
    }
    logger.warn("Skipping: RESEND_API_KEY or RESEND_FROM is not configured.");
    return;
  }

  const resend = new Resend(apiKey);

  const { error } = await resend.emails.send(
    {
      from,
      to: options.to,
      subject: options.subject,
      html: options.html,
    },
    {
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
    },
  );

  if (error) {
    // The key was used already, for wording that has since changed: it has been sent.
    if (options.idempotencyKey && error.name === "invalid_idempotent_request") {
      console.warn("[sendEmail] Already sent under this idempotency key.");
      return;
    }
    throw new Error(`Resend API error: ${error.message}`);
  }
}
