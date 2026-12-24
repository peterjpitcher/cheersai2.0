// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Dialog, DialogContent, DialogTitle } from './dialog';
import { Sheet, SheetContent, SheetTitle } from './sheet';

describe('the close button', () => {
  it.each([
    ['dialog', <Dialog key="d" open><DialogContent aria-describedby={undefined}><DialogTitle>Title</DialogTitle></DialogContent></Dialog>],
    ['side panel', <Sheet key="s" open><SheetContent aria-describedby={undefined}><SheetTitle>Title</SheetTitle></SheetContent></Sheet>],
  ])('of a %s is big enough to tap', (_name, element) => {
    render(element);
    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass('h-11', 'w-11');
  });
});
