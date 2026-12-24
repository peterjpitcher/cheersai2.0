'use client';

import { useRouter } from 'next/navigation';
import { useTransition, type ComponentType } from 'react';

import {
  activateOptimisationReplacementAd,
  applyOptimisationRecommendation,
  dismissOptimisationRecommendation,
  setCampaignControlledTest,
} from '@/app/(app)/campaigns/actions';
import { useToast } from '@/components/providers/toast-provider';
import { Btn } from '@/components/ui/button';

interface ActionButtonProps {
  run: () => Promise<{ success?: boolean; error?: string }>;
  label: string;
  variant?: 'primary' | 'outline';
  icon?: ComponentType<{ className?: string }>;
  successMessage: string;
  errorTitle: string;
}

/** A button for a server action: busy while it runs, and it says whether it worked. */
export function ActionButton({ run, label, variant = 'outline', icon, successMessage, errorTitle }: ActionButtonProps) {
  const toast = useToast();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  return (
    <Btn
      type="button"
      variant={variant}
      size="sm"
      icon={icon}
      className="max-md:min-h-11"
      disabled={isPending}
      onClick={() =>
        startTransition(async () => {
          try {
            const result = await run();
            if (result.error) toast.error(errorTitle, { description: result.error });
            else toast.success(successMessage);
            // Refreshed either way: a failed action may have saved a reason.
            router.refresh();
          } catch {
            toast.error(errorTitle, { description: 'Something went wrong. Refresh the page and check before trying again.' });
          }
        })
      }
    >
      {label}
    </Btn>
  );
}

export function ApplyRecommendationButton({ actionId }: { actionId: string }) {
  return (
    <ActionButton
      run={() => applyOptimisationRecommendation(actionId)}
      label="Create paused replacement"
      successMessage="Paused replacement ad created"
      errorTitle="Could not apply recommendation"
    />
  );
}

export function ActivateReplacementButton({ actionId }: { actionId: string }) {
  return (
    <ActionButton
      run={() => activateOptimisationReplacementAd(actionId)}
      label="Switch on replacement ad"
      successMessage="Replacement ad switched on"
      errorTitle="Could not switch on the replacement ad"
    />
  );
}

export function DismissRecommendationButton({ actionId }: { actionId: string }) {
  return (
    <ActionButton
      run={() => dismissOptimisationRecommendation(actionId)}
      label="Dismiss"
      successMessage="Recommendation dismissed"
      errorTitle="Could not dismiss"
    />
  );
}

export function ControlledTestButton({ campaignId, enabled }: { campaignId: string; enabled: boolean }) {
  return (
    <ActionButton
      run={() => setCampaignControlledTest(campaignId, !enabled)}
      label={enabled ? 'End controlled test' : 'Mark as controlled test'}
      successMessage={enabled ? 'Controlled test ended' : 'Marked as a controlled test'}
      errorTitle="The controlled test was not changed"
    />
  );
}
