// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const address = vi.hoisted(() => ({ draft: null as string | null }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(address.draft ? { draft: address.draft } : {}),
}));
vi.mock('@/components/providers/auth-provider', () => ({ useAuth: () => ({ accountId: 'acc-1' }) }));
// Remembers the draft it started with, as the wizard does.
vi.mock('@/features/create/create-wizard', () => ({
  CreateWizard: ({ initialDraftId, onDraftCreated }: { initialDraftId?: string; onDraftCreated: (id: string) => void }) => {
    const [held, setHeld] = useState(initialDraftId ?? 'blank');
    const [typed, setTyped] = useState('');
    useEffect(() => undefined, []);
    return (
      <>
        <p>holding {held}{typed}</p>
        <button type="button" onClick={() => { setHeld('B'); setTyped(' typed'); onDraftCreated('B'); }}>Next</button>
      </>
    );
  },
}));

import { CreatePageClient } from '@/features/create/create-page-client';

beforeEach(() => {
  address.draft = null;
});
afterEach(cleanup);

describe('<CreatePageClient />', () => {
  it('starts a blank wizard when Create is pressed with a draft open', () => {
    address.draft = 'A';
    const view = render(<CreatePageClient initialDraftId="A" />);
    expect(screen.getByText('holding A')).toBeInTheDocument();

    address.draft = null;
    view.rerender(<CreatePageClient />);

    expect(screen.getByText('holding blank')).toBeInTheDocument();
  });

  it('keeps the wizard when its own new draft appears in the address, and resets after that', () => {
    const view = render(<CreatePageClient />);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    address.draft = 'B';
    view.rerender(<CreatePageClient />);
    expect(screen.getByText('holding B typed')).toBeInTheDocument();

    address.draft = null;
    view.rerender(<CreatePageClient />);
    expect(screen.getByText('holding blank')).toBeInTheDocument();
  });
});
