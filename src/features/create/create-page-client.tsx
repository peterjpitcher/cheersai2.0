'use client';

import { useCallback, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';

import { CreateFlowContainer } from '@/features/create/create-flow-container';
import { CreateWizard } from '@/features/create/create-wizard';
import { useAuth } from '@/components/providers/auth-provider';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface CreatePageClientProps {
  initialDraftId?: string;
  /** Accepted for backward compatibility with ?flow= links; the wizard's
   * Brief step is where the content type is chosen, so it is not used here. */
  initialFlow?: string;
  /** The day a new post was asked for, from ?date=. */
  initialDate?: string;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Client shell for the /create page.
 *
 * Opens the create wizard directly. There is no separate launcher screen —
 * the wizard's first step (Brief) is where the content type is chosen, so a
 * preceding "what are we making?" grid would just ask the same question twice.
 */
export function CreatePageClient({ initialDraftId, initialDate }: CreatePageClientProps): React.JSX.Element {
  const router = useRouter();
  const user = useAuth();
  const [wizardOpen, setWizardOpen] = useState(true);

  // Pressing Create while a draft is open changes only the address, so the
  // wizard is started again when the address no longer names the draft it holds.
  const addressDraft = useSearchParams().get('draft');
  const [session, setSession] = useState({ key: 0, seen: addressDraft, draft: initialDraftId ?? null });
  if (addressDraft !== session.seen) {
    const changed = addressDraft !== session.draft;
    setSession({ key: session.key + (changed ? 1 : 0), seen: addressDraft, draft: addressDraft });
  }
  const handleDraftCreated = useCallback((draftId: string) => {
    setSession((current) => ({ ...current, draft: draftId }));
  }, []);

  // The launcher is gone, so closing/cancelling returns to the planner —
  // which is also where freshly scheduled posts appear.
  const handleWizardClose = useCallback(() => {
    setWizardOpen(false);
    router.push('/planner');
  }, [router]);

  const handleDraftSaved = useCallback(() => {
    setWizardOpen(false);
    router.push('/planner/drafts?saved=1');
  }, [router]);

  return (
    <CreateFlowContainer open={wizardOpen} onOpenChange={setWizardOpen} title="Create Content">
      <CreateWizard
        key={session.key}
        initialDraftId={session.key ? session.draft ?? undefined : initialDraftId}
        onDraftCreated={handleDraftCreated}
        initialDate={session.key ? undefined : initialDate}
        accountId={user?.accountId ?? ''}
        onClose={handleWizardClose}
        onDraftSaved={handleDraftSaved}
      />
    </CreateFlowContainer>
  );
}
