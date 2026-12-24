'use client';

import { useCallback } from 'react';

import { useConfirm, type ConfirmOptions } from '@/components/ui/confirm-dialog';

type Question = ConfirmOptions & { postIds?: string[] };
export interface Answer {
  confirmed?: boolean;
  postIds?: string[];
}

/**
 * Run a save that may stop posts going out. The server answers with what would
 * happen and changes nothing; the owner is asked, and a yes runs it again with
 * the posts that were listed. If those have changed, the server asks again.
 * Answers null when the owner says no.
 */
export function useConfirmedChange(): {
  run: <T extends { needsConfirm?: Question }>(change: (answer: Answer) => Promise<T>) => Promise<T | null>;
  confirm: ReturnType<typeof useConfirm>['confirm'];
  confirmDialog: React.JSX.Element;
} {
  const { confirm, confirmDialog } = useConfirm();
  const run = useCallback(
    async <T extends { needsConfirm?: Question }>(change: (answer: Answer) => Promise<T>): Promise<T | null> => {
      let result = await change({});
      while (result.needsConfirm) {
        if (!(await confirm(result.needsConfirm))) return null;
        result = await change({ confirmed: true, postIds: result.needsConfirm.postIds });
      }
      return result;
    },
    [confirm],
  );
  return { run, confirm, confirmDialog };
}
