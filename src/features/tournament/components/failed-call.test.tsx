// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CreateTournamentModal } from '@/features/tournament/components/CreateTournamentModal';

// A call that throws (a dropped connection) says so and frees the button.

const create = vi.fn(async () => {
  throw new Error('network down');
});
vi.mock('@/app/actions/tournament', () => ({ createTournament: () => create() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }), unstable_rethrow: () => {} }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('@/lib/sentry/browser', () => ({ reportBrowserError: vi.fn() }));

afterEach(cleanup);

describe('creating a tournament when the call throws', () => {
  it('shows a plain message and lets the owner try again', async () => {
    render(<CreateTournamentModal open onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText('e.g. FIFA World Cup 2026'), { target: { value: 'Cup' } });
    const button = screen.getByRole('button', { name: /create tournament/i }) as HTMLButtonElement;
    fireEvent.click(button);

    await waitFor(() => expect(screen.getByText(/could not confirm/i)).toBeTruthy());
    expect(button.disabled).toBe(false);
    expect(document.body.textContent).not.toContain('network down');
  });
});
