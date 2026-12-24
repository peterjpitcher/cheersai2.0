// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
  ])('"%s" sends that answer once', async (name, answer) => {
    render(<UnconfirmedSendCard contentId="content-1" platform="instagram" canSend />);

    press(name);
    if (answer === 'send') {
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Send it now' }));
    }

    await waitFor(() => expect(answerUnconfirmedSend).toHaveBeenCalledWith({ contentId: 'content-1', answer }));
    expect(refresh).not.toHaveBeenCalled();
  });

  it('sends nothing when the duplicate warning is turned down', async () => {
    render(<UnconfirmedSendCard contentId="content-1" platform="facebook" canSend />);

    press('No, send it');

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('post it twice');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(answerUnconfirmedSend).not.toHaveBeenCalled();
  });

  it.each([
    ['refuses', () => answerUnconfirmedSend.mockResolvedValue({ error: 'That did not save. Please try again.' })],
    ['throws', () => answerUnconfirmedSend.mockRejectedValue(new Error('boom'))],
  ])('shows an error when the answer %s', async (name, arrange) => {
    arrange();
    render(<UnconfirmedSendCard contentId="content-1" platform="facebook" canSend />);

    press('Yes, it is there');

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
    // A refusal means the card may be out of date.
    expect(refresh).toHaveBeenCalledTimes(name === 'refuses' ? 1 : 0);
  });

  it('does not offer to send what was already accepted', () => {
    render(<UnconfirmedSendCard contentId="content-1" platform="facebook" canSend={false} />);

    expect(screen.queryByRole('button', { name: 'No, send it' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Leave it' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Yes, it is there' })).toBeTruthy();
    expect(screen.getByText(/Facebook accepted this post/)).toBeTruthy();
  });
});
