'use client';

import { useCallback, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';

export interface ConfirmOptions {
  /** The question, naming the action: "Delete this post?" */
  title: string;
  /** What will happen, in plain words. */
  description: string;
  /** The button that does it: "Delete", "Remove". */
  confirmLabel: string;
  /** "primary" for a step that spends or saves rather than removes. */
  tone?: 'danger' | 'primary';
}

/**
 * The one way to ask before a destructive or costly action. Render `confirmDialog` once
 * in the component and await `confirm(...)`, which answers true only when the
 * named button is pressed.
 */
export function useConfirm(): {
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  confirmDialog: React.JSX.Element;
} {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const [open, setOpen] = useState(false);
  const resolver = useRef<((answer: boolean) => void) | null>(null);

  const settle = useCallback((answer: boolean) => {
    resolver.current?.(answer);
    resolver.current = null;
    setOpen(false);
  }, []);

  const confirm = useCallback((next: ConfirmOptions) => {
    // A question still open is answered no before another replaces it.
    resolver.current?.(false);
    setOptions(next);
    setOpen(true);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const confirmDialog = (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : settle(false))}>
      {/* Above the hand-made media pickers, which sit at z-100. */}
      <DialogContent className="z-[120] max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto">
        <DialogTitle className="pr-8 leading-snug">{options?.title}</DialogTitle>
        <DialogDescription className="whitespace-pre-line">{options?.description}</DialogDescription>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" size="lg" className="max-md:min-h-11" onClick={() => settle(false)}>
            Cancel
          </Button>
          <Button type="button" variant={options?.tone ?? 'danger'} size="lg" className="max-md:min-h-11" onClick={() => settle(true)}>
            {options?.confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );

  return { confirm, confirmDialog };
}
