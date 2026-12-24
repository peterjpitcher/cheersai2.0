/** @vitest-environment jsdom */
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = { success: vi.fn(), error: vi.fn() };
let query = '';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(query),
}));
vi.mock('@/components/providers/toast-provider', () => ({ useToast: () => toast }));

import { ConnectionOAuthHandler } from '@/features/connections/connection-oauth-handler';
import { CONNECT_MESSAGES } from '@/lib/connections/messages';
import { toastCodeFor } from '@/lib/connections/toast-messages';

describe('Connections toast', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it('shows the listed words for a code', () => {
    query = `oauth=error&provider=gbp&message=${toastCodeFor(CONNECT_MESSAGES.expiredLink)}`;
    render(<ConnectionOAuthHandler />);
    expect(toast.error).toHaveBeenCalledWith('Could not connect Google', { description: CONNECT_MESSAGES.expiredLink });
  });

  it('never shows words taken from the address', () => {
    query = 'oauth=error&provider=Some+words&message=Other+words';
    render(<ConnectionOAuthHandler />);
    expect(toast.error).toHaveBeenCalledWith('Could not finish connection', { description: CONNECT_MESSAGES.cancelled });
  });
});
