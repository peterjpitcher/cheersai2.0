/**
 * A scheduled post whose last try did not work, on its own page: it is either
 * being retried or on hold, not failed. Facebook and Instagram keep this in
 * publish_jobs, LinkedIn and Pinterest in their send job.
 */

import { Clock } from 'lucide-react';

import { requireAuthContext } from '@/lib/auth/server';
import { publishFailureText } from '@/lib/publishing/failure-messages';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { formatUkShortDateTime } from '@/lib/utils/date';

interface SendStatusNoticeProps {
  contentId: string;
  platform: string;
  placement: string;
  lastError: string | null;
}

export async function SendStatusNotice({ contentId, platform, placement, lastError }: SendStatusNoticeProps): Promise<React.ReactElement | null> {
  const { accountId } = await requireAuthContext();
  const service = createServiceSupabaseClient();
  const appSent = platform === 'linkedin' || platform === 'pinterest';
  const { data, error } = appSent
    ? await service
        .from('platform_send_jobs')
        .select('state, next_attempt_at')
        .eq('account_id', accountId)
        .eq('content_item_id', contentId)
        .limit(1)
    : await service
        .from('publish_jobs')
        .select('status, next_attempt_at')
        .eq('account_id', accountId)
        .eq('content_item_id', contentId)
        .in('status', ['queued', 'held', 'in_progress'])
        .limit(1);

  if (error) console.error('[planner] the send state could not be read', error.message);

  const job = data?.[0] as { state?: string; status?: string; next_attempt_at: string | null } | undefined;
  const held = (job?.state ?? job?.status) === 'held';
  if (!error && !held && !lastError) return null;

  const title = error
    ? 'We could not check whether this post is on hold or being retried.'
    : held
    ? 'This post is on hold.'
    : job?.next_attempt_at
      ? `Retrying at ${formatUkShortDateTime(job.next_attempt_at)}`
      : 'The last try did not work. We are trying again.';

  return (
    <section
      role="status"
      className="flex items-start gap-3 rounded-lg border p-4 text-sm"
      style={{ borderColor: 'var(--c-orange)', backgroundColor: 'var(--c-orange-tint)', color: 'var(--c-ink)' }}
    >
      <Clock className="mt-0.5 h-4 w-4 shrink-0" />
      <div>
        <p className="font-medium">{title}</p>
        {lastError ? (
          <p style={{ color: 'var(--c-ink-2)' }}>{publishFailureText({ error: lastError, platform, placement })}</p>
        ) : null}
      </div>
    </section>
  );
}
