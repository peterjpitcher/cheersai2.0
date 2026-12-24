'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';

import { answerUnconfirmedSend, type UnconfirmedAnswer } from '@/app/actions/publish-unconfirmed';
import { useToast } from '@/components/providers/toast-provider';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/components/ui/confirm-dialog';

interface UnconfirmedSendCardProps {
  contentId: string;
  platform: 'facebook' | 'instagram';
  /** False when the platform gave the post an id, so only saving the result failed. */
  canSend: boolean;
}

const DONE: Record<UnconfirmedAnswer, string> = {
  yes: 'Marked as posted',
  send: 'Sending it now',
  leave: 'Left as it is',
};

export function UnconfirmedSendCard({ contentId, platform, canSend }: UnconfirmedSendCardProps): React.JSX.Element {
  const where = platform === 'instagram' ? 'Instagram' : 'Facebook';
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const { confirm, confirmDialog } = useConfirm();

  const answer = async (choice: UnconfirmedAnswer): Promise<void> => {
    if (
      choice === 'send' &&
      !(await confirm({
        title: 'Send it now?',
        description: `Check ${where} first. If the post is already there, sending it again will post it twice.`,
        confirmLabel: 'Send it now',
      }))
    ) {
      return;
    }
    startTransition(async () => {
      try {
        const result = await answerUnconfirmedSend({ contentId, answer: choice });
        if (result.error) {
          toast.error('Not saved', { description: result.error });
          router.refresh();
          return;
        }
        toast.success(DONE[choice]);
      } catch {
        toast.error('Not saved', { description: 'Please try again.' });
        router.refresh();
      }
    });
  };

  return (
    <section
      aria-label="Did this post go out?"
      className="flex flex-col gap-3"
      style={{
        backgroundColor: 'var(--c-card-raised)',
        border: '1px solid var(--c-line-2)',
        borderRadius: 18,
        padding: 28,
        boxShadow: 'var(--sh-sm)',
      }}
    >
      <h2 className="text-[15px] font-semibold" style={{ color: 'var(--c-ink)' }}>
        Did this post go out?
      </h2>
      <p className="text-[15px]" style={{ color: 'var(--c-ink-2)' }}>
        {canSend
          ? `We could not confirm that ${where} received it, so we have not sent it again. Check ${where}, then tell us.`
          : `${where} accepted this post but we could not save the result, so it will not be sent again. Check ${where}, then tell us.`}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="primary" size="md" className="max-md:min-h-11" disabled={isPending} onClick={() => answer('yes')}>
          Yes, it is there
        </Button>
        {canSend && (
          <Button type="button" variant="secondary" size="md" className="max-md:min-h-11" disabled={isPending} onClick={() => answer('send')}>
            No, send it
          </Button>
        )}
        {canSend && (
          <Button type="button" variant="ghost" size="md" className="max-md:min-h-11" disabled={isPending} onClick={() => answer('leave')}>
            Leave it
          </Button>
        )}
      </div>
      {confirmDialog}
    </section>
  );
}
