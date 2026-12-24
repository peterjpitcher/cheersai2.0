// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import { AppProviders } from './app-providers';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('app providers', () => {
  it('shows the messages raised by useAction and the link page editor', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
    render(<AppProviders><p>page</p></AppProviders>);

    toast.error('We could not confirm that.');

    expect(await screen.findByText('We could not confirm that.')).toBeTruthy();
  });
});
