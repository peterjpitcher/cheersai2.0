'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import { useConfirm } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/providers/toast-provider';
import { publishCampaign, pauseCampaign, syncCampaignPerformance } from '@/app/(app)/campaigns/[id]/actions';
import { checkCampaignOnMeta, resumeCampaign } from '@/app/(app)/campaigns/[id]/lifecycle-actions';
import { describeSpend, type SpendTerms } from '@/lib/campaigns/spend';

interface CampaignActionsProps {
  campaignId: string;
  status: string;
  hasMetaCampaign: boolean;
  /** Publishing, pausing and resuming are for owners; members see the campaign only. */
  isOwner: boolean;
  /** What publishing or resuming would spend. */
  terms: SpendTerms;
  campaignKind: string;
  /** The end date has passed. */
  finished?: boolean;
  /** Meta last reported it as possibly delivering. */
  metaOn?: boolean;
}

type ActionName = 'sync' | 'pause' | 'publish' | 'resume' | 'check';
type ActionResult = { success?: boolean; error?: string; message?: string };

const BUTTON = 'min-h-11 rounded-full px-4 py-2 text-sm font-semibold transition disabled:opacity-60';
const QUIET = { border: '1px solid var(--c-line)', backgroundColor: 'var(--c-card)', color: 'var(--c-ink-2)' };
const STOP = { border: '1px solid var(--c-orange)', backgroundColor: 'var(--c-orange-soft)', color: 'var(--c-orange-hi)' };
const GO = { backgroundColor: 'var(--c-orange)', color: 'white' };

export function CampaignActions({ campaignId, status, hasMetaCampaign, isOwner, terms, campaignKind, finished = false, metaOn = false }: CampaignActionsProps) {
  const toast = useToast();
  const { confirm, confirmDialog } = useConfirm();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [pendingAction, setPendingAction] = useState<ActionName | null>(null);
  const isBusy = isPending || pendingAction !== null;

  function run(name: ActionName, action: () => Promise<ActionResult>, done: string, failed: string) {
    setPendingAction(name);
    startTransition(async () => {
      try {
        const result = await action();
        if (result.success) {
          toast.success(result.message ?? done);
        } else {
          toast.error(failed, { description: result.error });
        }
        // Always refresh: a failed action may have changed the status or saved a reason.
        router.refresh();
      } catch {
        toast.error(failed, { description: 'Something went wrong. Refresh the page to see where the campaign is.' });
      } finally {
        setPendingAction(null);
      }
    });
  }

  function confirmSpend(verb: 'Publish' | 'Resume'): Promise<boolean> {
    const note = verb === 'Resume' ? ' Any ad paused in Ads Manager is switched back on.' : '';
    return confirm({
      title: `${verb} this campaign?`,
      description: `This will spend ${describeSpend(terms, campaignKind)}${note}`,
      confirmLabel: verb === 'Publish' ? 'Publish and spend' : 'Resume and spend',
      tone: 'primary',
    });
  }

  const button = (name: ActionName, label: string, busyLabel: string, style: React.CSSProperties, onClick: () => void) => (
    <button type="button" disabled={isBusy} onClick={onClick} className={BUTTON} style={style}>
      {pendingAction === name ? busyLabel : label}
    </button>
  );

  // Finished ones have nothing to pause unless Meta says they are still on.
  const over = finished && (status === 'ACTIVE' || status === 'PAUSED' || status === 'COMPLETED');
  const canPause = isOwner && hasMetaCampaign &&
    (over ? metaOn : ['ACTIVE', 'NEEDS_ATTENTION', 'DRAFT'].includes(status));
  const canCheck = hasMetaCampaign && ['NEEDS_ATTENTION', 'DRAFT'].includes(status);

  return (
    <div className="flex flex-wrap justify-end gap-2">
      {confirmDialog}
      {hasMetaCampaign &&
        button('sync', 'Sync performance', 'Syncing…', QUIET, () =>
          run('sync', () => syncCampaignPerformance(campaignId) as Promise<ActionResult>, 'Performance synced', 'Sync failed'))}
      {canCheck &&
        button('check', 'Check on Meta', 'Checking…', QUIET, () =>
          run('check', () => checkCampaignOnMeta(campaignId), 'Checked', 'Check failed'))}
      {canPause &&
        button('pause', 'Pause campaign', 'Pausing…', STOP, () =>
          run('pause', () => pauseCampaign(campaignId), 'Campaign paused', 'Pause failed'))}
      {isOwner && status === 'PAUSED' && hasMetaCampaign && !over &&
        button('resume', 'Resume campaign', 'Resuming…', GO, () => {
          void confirmSpend('Resume').then((yes) => {
            if (yes) run('resume', () => resumeCampaign(campaignId, terms), 'Campaign resumed', 'Resume failed');
          });
        })}
      {isOwner && status === 'DRAFT' &&
        button('publish', 'Publish', 'Publishing…', GO, () => {
          void confirmSpend('Publish').then((yes) => {
            if (yes) run('publish', () => publishCampaign(campaignId, terms), 'Campaign published to Meta', 'Publish failed');
          });
        })}
      {!isOwner && status === 'DRAFT' && (
        <p className="text-sm" style={{ color: 'var(--c-ink-3)' }}>Only an owner can publish this campaign.</p>
      )}
    </div>
  );
}
