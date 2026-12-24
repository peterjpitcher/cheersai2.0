'use client';

/**
 * Auto-save hook for the create wizard (D-03).
 *
 * Saves run one at a time, in the order asked, so an older state can never land
 * on top of a newer one. A save that fails is reported and is not remembered as
 * done, so the same state is sent again next time.
 */

import { useCallback, useRef, useState } from 'react';

import { saveDraft } from '@/app/actions/content';
import type { DraftState } from '@/types/content';

export interface DraftSaveResult {
  error?: string;
}

const SAVE_FAILED = 'We could not save your draft. Please try again.';

export function useAutoSaveDraft(contentId: string | null): {
  /** `draftId` is for the first save, made before the new id has rendered. */
  save: (data: DraftState, draftId?: string) => Promise<DraftSaveResult>;
  isSaving: boolean;
  lastError: string | null;
} {
  const chainRef = useRef<Promise<DraftSaveResult>>(Promise.resolve({}));
  const queuedRef = useRef('');
  const pendingRef = useRef(0);
  const [isSaving, setIsSaving] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);

  const save = useCallback(
    (data: DraftState, draftId?: string): Promise<DraftSaveResult> => {
      const id = draftId ?? contentId;
      if (!id) return Promise.resolve({}); // Not yet persisted
      const serialized = `${id}:${JSON.stringify(data)}`;
      if (serialized === queuedRef.current) return chainRef.current; // No change
      queuedRef.current = serialized;
      pendingRef.current += 1;
      setIsSaving(true);

      chainRef.current = chainRef.current.then(async () => {
        let result: DraftSaveResult;
        try {
          result = await saveDraft(id, data);
        } catch {
          // A thrown server action reaches the browser as technical text: never show it.
          result = { error: SAVE_FAILED };
        }
        if (result.error && queuedRef.current === serialized) queuedRef.current = '';
        pendingRef.current -= 1;
        setIsSaving(pendingRef.current > 0);
        setLastError(result.error ?? null);
        return result;
      });
      return chainRef.current;
    },
    [contentId],
  );

  return { save, isSaving, lastError };
}
