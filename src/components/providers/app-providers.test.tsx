// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AppProviders } from './app-providers';
import { appToast } from './toast-provider';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('app providers', () => {
  it('shows the messages raised by useAction', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
    render(<AppProviders><p>page</p></AppProviders>);

    act(() => appToast.error('We could not confirm that.'));

    expect(await screen.findByText('We could not confirm that.')).toBeTruthy();
  });
});
