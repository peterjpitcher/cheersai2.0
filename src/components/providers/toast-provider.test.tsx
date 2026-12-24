// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';

import { ToastProvider, appToast, useToast } from './toast-provider';

let toast: ReturnType<typeof useToast>;
function Grab({ found }: { found: (value: ReturnType<typeof useToast>) => void }): null {
  found(useToast());
  return null;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const mount = (extra?: React.ReactNode) =>
  render(
    <ToastProvider>
      <Grab found={(value) => (toast = value)} />
      {extra}
    </ToastProvider>,
  );

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const regionOf = (text: string) => screen.getByText(text).closest('[aria-live]');

describe('messages', () => {
  it('announces errors assertively and everything else politely', () => {
    mount();
    act(() => {
      toast.error('It failed');
      toast.success('It worked');
    });
    expect(regionOf('It failed')?.getAttribute('aria-live')).toBe('assertive');
    expect(regionOf('It worked')?.getAttribute('aria-live')).toBe('polite');
  });

  it('keeps an error until it is dismissed', () => {
    mount();
    act(() => void toast.error('It failed'));
    wait(600_000);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByText('It failed')).toBeNull();
  });

  it('keeps other messages for at least six seconds, whatever was asked', () => {
    mount();
    act(() => void toast.info('Saved', { durationMs: 1000 }));
    wait(5900);
    expect(screen.getByText('Saved')).toBeTruthy();
    wait(200);
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('stops the clock while the pointer or the focus is on a message', () => {
    mount();
    act(() => void toast.success('Saved'));
    const message = screen.getByText('Saved');
    wait(4000);
    fireEvent.pointerEnter(message.closest('.pointer-events-auto')!);
    act(() => screen.getByRole('button', { name: 'Dismiss notification' }).focus());
    wait(60_000);
    fireEvent.pointerLeave(message.closest('.pointer-events-auto')!);
    wait(60_000);
    // Focus still holds it.
    expect(screen.getByText('Saved')).toBeTruthy();
    act(() => screen.getByRole('button', { name: 'Dismiss notification' }).blur());
    wait(2100);
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('shows one copy of the same error', () => {
    mount();
    act(() => {
      appToast.error('No connection');
      appToast.error('No connection');
    });
    expect(screen.getAllByText('No connection')).toHaveLength(1);
  });

  it('can be read and dismissed over an open drawer without closing it', async () => {
    const onOpenChange = vi.fn();
    mount(
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent aria-describedby={undefined}>
          <SheetTitle>Post</SheetTitle>
        </SheetContent>
      </Sheet>,
    );
    wait(10);
    act(() => void toast.error('It failed'));
    expect(screen.getByText('It failed').closest('[aria-hidden="true"]')).toBeNull();
    const press = async (target: Element) => {
      await act(async () => {
        fireEvent.pointerDown(target, { button: 0 });
        fireEvent.pointerUp(target, { button: 0 });
        fireEvent.click(target);
        await vi.advanceTimersByTimeAsync(10);
      });
    };
    await press(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByText('It failed')).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    // The same press anywhere else does close it.
    const outside = document.body.appendChild(document.createElement('button'));
    await press(outside);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    outside.remove();
  });
});
