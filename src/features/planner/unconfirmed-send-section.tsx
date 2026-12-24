import { UnconfirmedSendCard } from '@/features/planner/unconfirmed-send-card';
import { requireAuthContext } from '@/lib/auth/server';
import { isMetaPlatform, type Platform } from '@/lib/platforms/registry';

import { UNCONFIRMED_ERROR_CODE } from '../../../supabase/functions/_shared/publish-unconfirmed';

interface UnconfirmedSendSectionProps {
  contentId: string;
  platform: Platform | null;
  status: string;
}

/** The "Did this post go out?" question, when this Facebook or Instagram post is waiting for one. */
export async function UnconfirmedSendSection({
  contentId,
  platform,
  status,
}: UnconfirmedSendSectionProps): Promise<React.JSX.Element | null> {
  // An unconfirmed post stays "publishing" until it is answered.
  if (status !== 'publishing' || !platform || !isMetaPlatform(platform)) return null;

  const { supabase, accountId } = await requireAuthContext();
  const { data, error } = await supabase
    .from('publish_jobs')
    .select('id, provider_response')
    .eq('content_item_id', contentId)
    .eq('account_id', accountId)
    .eq('error_code', UNCONFIRMED_ERROR_CODE)
    .in('status', ['uncertain', 'failed'])
    .limit(1);

  if (error) {
    return (
      <p role="alert" className="text-[14px]" style={{ color: 'var(--c-claret)' }}>
        We could not check how this post got on. Reload the page to try again.
      </p>
    );
  }
  if (!data?.length) return null;

  // An id from the platform means it has the post: sending again is not offered.
  const response = data[0]?.provider_response as { send?: { externalId?: string } } | null | undefined;

  return <UnconfirmedSendCard contentId={contentId} platform={platform} canSend={!response?.send?.externalId} />;
}
