// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const answerUnconfirmedSend = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const refresh = vi.hoisted(() => vi.fn());

vi.mock('@/app/actions/publish-unconfirmed', () => ({ answerUnconfirmedSend }));
vi.mock('@/components/providers/toast-provider', () => ({ useToast: () => toast }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { UnconfirmedSendCard } from '@/features/planner/unconfirmed-send-card';

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  vi.clearAllMocks();
  answerUnconfirmedSend.mockResolvedValue({ success: true });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the "Did this post go out?" card', () => {
  it.each([
    ['Yes, it is there', 'yes'],
    ['No, send it', 'send'],
    ['Leave it', 'leave'],
  ])('"%s" sends that answer and refreshes the page', async (name, answer) => {
    render(<UnconfirmedSendCard contentId="content-1" platform="instagram" canSend />);

    press(name);

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(answerUnconfirmedSend).toHaveBeenCalledWith({ contentId: 'content-1', answer });
  });

  it('sends nothing when the duplicate warning is turned down', () => {
    vi.mocked(window.confirm).mockReturnValue(false);
    render(<UnconfirmedSendCard contentId="content-1" platform="facebook" canSend />);

    press('No, send it');

    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('post it twice'));
    expect(answerUnconfirmedSend).not.toHaveBeenCalled();
  });

  it.each([
    ['refuses', () => answerUnconfirmedSend.mockResolvedValue({ error: 'That did not save. Please try again.' })],
    ['throws', () => answerUnconfirmedSend.mockRejectedValue(new Error('boom'))],
  ])('shows an error when the answer %s', async (_name, arrange) => {
    arrange();
    render(<UnconfirmedSendCard contentId="content-1" platform="facebook" canSend />);

    press('Yes, it is there');

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it('does not offer to send what was already accepted', () => {
    render(<UnconfirmedSendCard contentId="content-1" platform="facebook" canSend={false} />);

    expect(screen.queryByRole('button', { name: 'No, send it' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Leave it' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Yes, it is there' })).toBeTruthy();
    expect(screen.getByText(/Facebook accepted this post/)).toBeTruthy();
  });
});
