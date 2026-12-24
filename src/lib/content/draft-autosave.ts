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
  /** Another tab or device saved this draft since it was loaded. */
  conflict?: boolean;
}

const SAVE_FAILED = 'We could not save your draft. Please try again.';

export function useAutoSaveDraft(contentId: string | null): {
  /** `draftId` is for the first save, made before the new id has rendered. */
  save: (data: DraftState, draftId?: string) => Promise<DraftSaveResult>;
  /** Start again from a draft just loaded: `data` is what is already stored. */
  adopt: (data: DraftState, revision: string | null) => void;
  isSaving: boolean;
  lastError: string | null;
  conflict: boolean;
} {
  const chainRef = useRef<Promise<DraftSaveResult>>(Promise.resolve({}));
  const queuedRef = useRef('');
  const revisionRef = useRef<string | null>(null);
  const conflictRef = useRef<DraftSaveResult | null>(null);
  const pendingRef = useRef(0);
  const [isSaving, setIsSaving] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  const adopt = useCallback(
    (data: DraftState, revision: string | null): void => {
      revisionRef.current = revision;
      conflictRef.current = null;
      queuedRef.current = `${contentId}:${JSON.stringify(data)}`;
      chainRef.current = Promise.resolve({});
      setLastError(null);
      setConflict(false);
    },
    [contentId],
  );

  const save = useCallback(
    (data: DraftState, draftId?: string): Promise<DraftSaveResult> => {
      const id = draftId ?? contentId;
      if (!id) return Promise.resolve({}); // Not yet persisted
      // Nothing more is written over someone else's work until it is reloaded.
      if (conflictRef.current) return Promise.resolve(conflictRef.current);
      const serialized = `${id}:${JSON.stringify(data)}`;
      if (serialized === queuedRef.current) return chainRef.current; // No change
      queuedRef.current = serialized;
      pendingRef.current += 1;
      setIsSaving(true);

      chainRef.current = chainRef.current.then(async () => {
        let result: DraftSaveResult & { revision?: string };
        try {
          result = conflictRef.current ?? (await saveDraft(id, data, revisionRef.current));
        } catch {
          // A thrown server action reaches the browser as technical text: never show it.
          result = { error: SAVE_FAILED };
        }
        if (result.revision) revisionRef.current = result.revision;
        if (result.conflict) {
          conflictRef.current = result;
          setConflict(true);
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

  return { save, adopt, isSaving, lastError, conflict };
}
