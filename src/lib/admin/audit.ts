/**
 * Global admin audit logger (multi-brand).
 *
 * Writes to public.admin_audit, which is brand-agnostic and survives brand
 * deletion (unlike audit_log, whose account_id is NOT NULL and cascades). Used
 * for super-admin actions such as creating brands and granting/revoking access.
 */
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';
import { createServiceSupabaseClient } from '@/lib/supabase/service';

export type AdminAction =
  | 'create_brand'
  | 'archive_brand'
  | 'invite_user'
  | 'send_password_link'
  | 'set_brand_feature'
  | 'set_billing_override'
  | 'stripe_resync'
  | 'operator_stripe_webhook_alert'
  | 'operator_stripe_invoice_alert'
  | 'operator_stripe_double_billing_alert'
  | 'operator_stripe_trial_card_alert'
  | 'offboard_brand'
  | 'export_brand_data'
  | 'venue_closure_request'
  | 'purge_brand'
  | 'operator_publish_failure_alert'
  | 'operator_publish_queue_stale_alert'
  | 'operator_publish_queue_version_alert'
  | 'operator_signup_alert'
  | 'self_serve_venue_created'
  | 'trial_refused_repeat_card'
  | 'team_invite'
  | 'team_remove'
  | 'team_role_change'
  | 'team_invitation_cancel'
  | 'team_invitation_accept'
  | 'team_invitation_decline'
  | 'assign_member'
  | 'revoke_member'
  | 'grant_admin'
  | 'revoke_admin'
  | 'set_booking_key'
  | 'clear_booking_key';

interface AdminAuditParams {
  /** Null for system actions (crons), e.g. operator alerts. */
  actorUserId: string | null;
  action: AdminAction;
  targetUserId?: string | null;
  targetAccountId?: string | null;
  detail?: Record<string, unknown>;
  result?: 'success' | 'failure';
}

export async function logAdminEvent(params: AdminAuditParams): Promise<void> {
  const db = createServiceSupabaseClient();
  await db
    .from('admin_audit')
    .insert({
      actor_user_id: params.actorUserId,
      action: params.action,
      target_user_id: params.targetUserId ?? null,
      target_account_id: params.targetAccountId ?? null,
      detail: params.detail ?? null,
      result: params.result ?? 'success',
    })
    .throwOnError();
}

const logger = createLogger('admin-audit');

/**
 * The audit line for a change that has already been saved. A failed write is
 * logged and reported, never thrown: the person must not be told their finished
 * change failed, and then make it twice.
 */
export async function recordAdminEvent(params: AdminAuditParams): Promise<void> {
  try {
    await logAdminEvent(params);
  } catch (error) {
    logger.error('admin audit write failed', toLoggableError(error), { action: params.action, targetAccountId: params.targetAccountId });
  }
}
