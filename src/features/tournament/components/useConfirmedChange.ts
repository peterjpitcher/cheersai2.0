'use client';

import { useCallback } from 'react';

import { useConfirm, type ConfirmOptions } from '@/components/ui/confirm-dialog';

/**
 * Run a save that may stop posts going out. The server answers with what would
 * happen and changes nothing; the owner is asked, and only a yes runs it again.
 * Answers null when the owner says no.
 */
export function useConfirmedChange(): {
  run: <T extends { needsConfirm?: ConfirmOptions }>(change: (options: { confirmed?: boolean }) => Promise<T>) => Promise<T | null>;
  confirm: ReturnType<typeof useConfirm>['confirm'];
  confirmDialog: React.JSX.Element;
} {
  const { confirm, confirmDialog } = useConfirm();
  const run = useCallback(
    async <T extends { needsConfirm?: ConfirmOptions }>(change: (options: { confirmed?: boolean }) => Promise<T>): Promise<T | null> => {
      const first = await change({});
      if (!first.needsConfirm) return first;
      return (await confirm(first.needsConfirm)) ? change({ confirmed: true }) : null;
    },
    [confirm],
  );
  return { run, confirm, confirmDialog };
}
