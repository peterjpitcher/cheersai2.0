// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const actions = vi.hoisted(() => ({
  setTeamMemberRole: vi.fn(async () => ({ success: true })),
  removeTeamMember: vi.fn(async () => ({ success: true })),
  inviteTeamMember: vi.fn(),
  cancelTeamInvitation: vi.fn(),
  resendTeamInvite: vi.fn(async () => ({ success: true })),
}));

vi.mock('@/app/(app)/settings/team-actions', () => actions);
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/components/providers/toast-provider', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));

import { TeamSection } from '@/features/settings/team-section';

const me = { userId: 'me', email: 'me@example.com', role: 'owner' as const, isYou: true };

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('<TeamSection /> changing yourself', () => {
  it.each([
    ['Remove', 'You will lose access to this brand straight away', 'Remove me', actions.removeTeamMember],
    ['Make member', 'You will lose owner rights', 'Make me a member', actions.setTeamMemberRole],
  ])('"%s" on your own row says what you will lose first', async (button, warning, confirmLabel, action) => {
    render(<TeamSection members={[me as never]} invitations={[]} canManage />);

    fireEvent.click(screen.getByRole('button', { name: button }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(warning);
    expect(action).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: confirmLabel }));
    await waitFor(() => expect(action).toHaveBeenCalled());
  });
});

describe('<TeamSection /> an invitation never taken up', () => {
  it('is marked, and the owner can send it again', async () => {
    const invitee = { userId: 'them', email: 'them@example.com', role: 'member' as const, isYou: false, signedIn: false };
    render(<TeamSection members={[invitee]} invitations={[]} canManage />);

    expect(screen.getByText(/Invite not accepted/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send again' }));

    await waitFor(() => expect(actions.resendTeamInvite).toHaveBeenCalledWith('them'));
  });
});
