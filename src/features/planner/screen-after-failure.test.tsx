// @vitest-environment jsdom
/**
 * A refused or thrown action redraws nothing by itself, and it may have done
 * part of its work, so each control asks for the screen again.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const refresh = vi.hoisted(() => vi.fn());
const actions = vi.hoisted(() => ({
  restorePlannerContent: vi.fn(),
  permanentlyDeletePlannerContent: vi.fn(),
  permanentlyDeleteAllTrashedPlannerContent: vi.fn(),
  deletePlannerContent: vi.fn(),
  approveDraftContent: vi.fn(),
  publishPlannerContentNow: vi.fn(),
  retryPlannerSend: vi.fn(),
  dismissPlannerNotification: vi.fn(),
  updatePlannerContentSchedule: vi.fn(),
}));
const disconnectProvider = vi.hoisted(() => vi.fn());
const answerUnconfirmedSend = vi.hoisted(() => vi.fn());
const moveGoogleVersion = vi.hoisted(() => vi.fn());
const library = vi.hoisted(() => ({
  deleteMediaAsset: vi.fn(),
  updateMediaAsset: vi.fn(),
  listHiddenMediaAssets: vi.fn(),
  unhideMediaAssets: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }), unstable_rethrow: () => {} }));
vi.mock('@/app/(app)/planner/actions', () => actions);
vi.mock('@/app/(app)/connections/actions', () => ({ disconnectProvider }));
vi.mock('@/app/actions/publish-unconfirmed', () => ({ answerUnconfirmedSend }));
vi.mock('@/app/(app)/planner/google-version-actions', () => ({ moveGoogleVersion }));
vi.mock('@/app/(app)/library/actions', () => library);
vi.mock('@/components/providers/toast-provider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() }),
}));

import { ConnectionDisconnectButton } from '@/features/connections/connection-disconnect-button';
import { HiddenMediaPanel } from '@/features/library/hidden-media-panel';
import { MediaAssetEditor } from '@/features/library/media-asset-editor';
import { ApproveDraftButton } from '@/features/planner/approve-draft-button';
import { DeleteContentButton } from '@/features/planner/delete-content-button';
import { DismissNotificationButton } from '@/features/planner/dismiss-notification-button';
import { GoogleTimeForm } from '@/features/planner/google-time-form';
import { CancelPostButton, PublishNowButton, RetrySendButton } from '@/features/planner/planner-post-actions';
import { PostSchedule } from '@/features/planner/post-schedule';
import {
  PermanentlyDeleteAllTrashButton,
  PermanentlyDeleteContentButton,
  RestoreContentButton,
} from '@/features/planner/restore-content-button';
import { UnconfirmedSendCard } from '@/features/planner/unconfirmed-send-card';

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const agree = async (name: string) => fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name }));
const redrawn = () => waitFor(() => expect(refresh).toHaveBeenCalled());

const refused = () => Promise.resolve({ error: 'No.' });
const thrown = () => Promise.reject(new Error('lost'));

describe.each([
  ['refused', refused],
  ['thrown', thrown],
])('after an action is %s', (_name, fail) => {
  it('restoring a post', async () => {
    actions.restorePlannerContent.mockImplementation(fail);
    render(<RestoreContentButton contentId="c1" />);
    press('Restore');
    await redrawn();
  });

  it('deleting a post for good', async () => {
    actions.permanentlyDeletePlannerContent.mockImplementation(fail);
    render(<PermanentlyDeleteContentButton contentId="c1" />);
    press('Delete for good');
    await agree('Delete for good');
    await redrawn();
  });

  it('moving a post to Trash', async () => {
    actions.deletePlannerContent.mockImplementation(fail);
    render(<DeleteContentButton contentId="c1" />);
    press('Delete');
    await agree('Delete');
    await redrawn();
  });

  it('disconnecting a platform', async () => {
    disconnectProvider.mockImplementation(fail);
    render(<ConnectionDisconnectButton provider="facebook" />);
    press('Disconnect Facebook');
    await agree('Disconnect');
    await redrawn();
  });
});

describe('after an action throws', () => {
  it('emptying Trash', async () => {
    actions.permanentlyDeleteAllTrashedPlannerContent.mockImplementation(thrown);
    render(<PermanentlyDeleteAllTrashButton />);
    press('Empty Trash');
    await agree('Empty Trash');
    await redrawn();
  });

  it('approving a draft', async () => {
    actions.approveDraftContent.mockImplementation(thrown);
    render(<ApproveDraftButton contentId="c1" />);
    press('Review & approve');
    await redrawn();
  });

  it('sending a post now', async () => {
    actions.publishPlannerContentNow.mockImplementation(thrown);
    render(<PublishNowButton contentId="c1" />);
    press(/publish|send|post/i);
    await redrawn();
  });

  it('cancelling a post', async () => {
    actions.deletePlannerContent.mockImplementation(thrown);
    render(<CancelPostButton contentId="c1" />);
    press(/cancel|delete/i);
    await agree('Delete post');
    await redrawn();
  });

  it('retrying a send', async () => {
    actions.retryPlannerSend.mockImplementation(thrown);
    render(<RetrySendButton contentId="c1" unconfirmed={false} />);
    press('Retry');
    await redrawn();
  });

  it('dismissing a notification', async () => {
    actions.dismissPlannerNotification.mockImplementation(thrown);
    render(<DismissNotificationButton notificationId="n1" />);
    press(/mark done/i);
    await redrawn();
  });

  it('answering an unconfirmed send', async () => {
    answerUnconfirmedSend.mockImplementation(thrown);
    render(<UnconfirmedSendCard contentId="c1" platform="facebook" canSend />);
    press(/yes/i);
    await redrawn();
  });

  it('moving a Google post', async () => {
    moveGoogleVersion.mockImplementation(thrown);
    render(<GoogleTimeForm contentId="c1" timezone="Europe/London" currentTime="2030-01-01T12:00:00.000Z" timezoneLabel="London" hasOwnTime={false} canMove />);
    fireEvent.change(screen.getByLabelText(/time/i, { selector: 'input[type="time"]' }), { target: { value: '13:00' } });
    fireEvent.submit(document.querySelector('form')!);
    await redrawn();
  });

  it('changing the time of a post', async () => {
    actions.updatePlannerContentSchedule.mockImplementation(thrown);
    const onRefused = vi.fn();
    render(
      <PostSchedule contentId="c1" scheduledFor="2030-01-01T12:00:00.000Z" canEdit timezone="Europe/London" channel="on Facebook" onSaved={vi.fn()} onRefused={onRefused} />,
    );
    press("Edit time");
    press(/save/i);
    await waitFor(() => expect(onRefused).toHaveBeenCalled());
  });

  it('showing hidden media again', async () => {
    library.listHiddenMediaAssets.mockResolvedValue([{ id: 'a1', fileName: 'Roast.png', tags: [], mediaType: 'image' }]);
    library.unhideMediaAssets.mockImplementation(thrown);
    render(<HiddenMediaPanel />);
    press('Show hidden media');
    const showAgain = await screen.findByRole('button', { name: /^(show|unhide|restore)\b(?!.*hidden media)/i });
    // The list can draw a moment before the button is ready to press.
    await waitFor(() => expect((showAgain as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(showAgain);
    await redrawn();
  });

  it('deleting a picture', async () => {
    library.deleteMediaAsset.mockImplementation(thrown);
    render(<MediaAssetEditor asset={{ id: 'a1', fileName: 'Roast.png', tags: [], mediaType: 'image' } as never} />);
    press(/delete/i);
    await agree('Delete');
    await redrawn();
  });
});

describe('after an action changes nothing', () => {
  it('asks again when Trash turns out to hold nothing to remove', async () => {
    actions.permanentlyDeleteAllTrashedPlannerContent.mockResolvedValue({ deletedCount: 0, keptCount: 0 });
    render(<PermanentlyDeleteAllTrashButton />);
    press('Empty Trash');
    await agree('Empty Trash');
    await redrawn();
  });
});
