// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PlannerMediaSwapButton } from '@/features/planner/planner-media-swap-button';

import { Dialog, DialogContent, DialogTitle } from './dialog';
import { Sheet, SheetContent, SheetTitle } from './sheet';

vi.mock('@/app/(app)/planner/actions', () => ({ loadPlannerMediaLibrary: vi.fn(async () => []) }));
vi.mock('@/features/planner/content-media-editor', () => ({
  PlannerContentMediaEditor: () => <button type="button">Pick a picture</button>,
}));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(10)));

function Opened({ kind }: { kind: 'dialog' | 'drawer' }) {
  const [open, setOpen] = useState(false);
  const Root = kind === 'dialog' ? Dialog : Sheet;
  const Content = kind === 'dialog' ? DialogContent : SheetContent;
  const Title = kind === 'dialog' ? DialogTitle : SheetTitle;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open it</button>
      <Root open={open} onOpenChange={setOpen}>
        <Content aria-describedby={undefined}>
          <Title>The thing</Title>
        </Content>
      </Root>
    </>
  );
}

describe('a dialog or drawer opened from state', () => {
  it.each(['dialog', 'drawer'] as const)('a %s takes focus, and gives it back on Escape', async (kind) => {
    render(<Opened kind={kind} />);
    const opener = screen.getByRole('button', { name: 'Open it' });
    opener.focus();
    fireEvent.click(opener);
    await settle();
    const dialog = screen.getByRole('dialog', { name: 'The thing' });
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(dialog, { key: 'Escape' });
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

describe('the media editor opened from a drawer', () => {
  it('can be used, closes alone and returns focus to its button', async () => {
    const onDrawer = vi.fn();
    render(
      <Sheet open onOpenChange={onDrawer}>
        <SheetContent aria-describedby={undefined}>
          <SheetTitle>Post</SheetTitle>
          <PlannerMediaSwapButton contentId="c1" initialMedia={[]} placement="feed" buttonLabel="Edit media" initialMediaLibrary={[]} />
        </SheetContent>
      </Sheet>,
    );
    await settle();
    const opener = screen.getByRole('button', { name: 'Edit media' });
    opener.focus();
    fireEvent.click(opener);
    await settle();

    const pick = screen.getByRole('button', { name: 'Pick a picture' });
    await act(async () => {
      fireEvent.pointerDown(pick, { button: 0 });
      fireEvent.pointerUp(pick, { button: 0 });
      fireEvent.click(pick);
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(onDrawer).not.toHaveBeenCalled();

    fireEvent.keyDown(pick, { key: 'Escape' });
    await settle();
    expect(screen.queryByRole('button', { name: 'Pick a picture' })).toBeNull();
    expect(onDrawer).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
  });
});
