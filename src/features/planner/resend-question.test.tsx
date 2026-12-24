// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApproveDraftButton } from "@/features/planner/approve-draft-button";
import { PublishNowButton } from "@/features/planner/planner-post-actions";
import { PostSchedule } from "@/features/planner/post-schedule";

const mocks = vi.hoisted(() => ({
  approve: vi.fn(),
  publishNow: vi.fn(),
  schedule: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("@/app/(app)/planner/actions", () => ({
  approveDraftContent: mocks.approve,
  publishPlannerContentNow: mocks.publishNow,
  updatePlannerContentSchedule: mocks.schedule,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/components/providers/toast-provider", () => ({ useToast: () => mocks.toast }));

const REFUSED = { error: "This post may already be out.", needsResendConfirm: true };
const SENT = { ok: true, scheduledFor: "2027-07-10T07:00:00.000Z", timezone: "Europe/London", warning: null };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function answer(button: string) {
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("post it twice");
  fireEvent.click(within(dialog).getByRole("button", { name: button }));
}

describe("a post that may already be out", () => {
  const schedule = () => {
    render(
      <PostSchedule contentId="c-1" scheduledFor="2027-07-09T07:00:00.000Z" canEdit timezone="Europe/London" channel="on Facebook" platformName="Facebook" onSaved={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit time" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
  };

  it("asks before moving its time, and sends the answer", async () => {
    mocks.schedule.mockResolvedValueOnce(REFUSED).mockResolvedValue(SENT);
    schedule();

    await answer("Send it again");

    await waitFor(() => expect(mocks.schedule).toHaveBeenLastCalledWith({ contentId: "c-1", date: "2027-07-09", time: "08:00", confirmResend: true }));
  });

  it("leaves the time alone when the answer is no", async () => {
    mocks.schedule.mockResolvedValue(REFUSED);
    schedule();

    await answer("Cancel");

    expect(mocks.schedule).toHaveBeenCalledTimes(1);
  });

  it("asks before Publish now", async () => {
    mocks.publishNow.mockResolvedValueOnce(REFUSED).mockResolvedValue(SENT);
    render(<PublishNowButton contentId="c-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Publish now" }));

    await answer("Send it now");

    await waitFor(() => expect(mocks.publishNow).toHaveBeenLastCalledWith({ contentId: "c-1", confirmResend: true }));
  });

  it("does not ask twice when the button already asked", async () => {
    mocks.publishNow.mockResolvedValue(SENT);
    render(<PublishNowButton contentId="c-1" confirmResend confirmMessage="Sending it again will post it twice." />);
    fireEvent.click(screen.getByRole("button", { name: "Publish now" }));

    await answer("Send it now");

    await waitFor(() => expect(mocks.publishNow).toHaveBeenCalledWith({ contentId: "c-1", confirmResend: true }));
    expect(mocks.publishNow).toHaveBeenCalledTimes(1);
  });

  it("asks before approving it", async () => {
    mocks.approve.mockResolvedValueOnce(REFUSED).mockResolvedValue({ status: "scheduled", scheduledFor: null });
    render(<ApproveDraftButton contentId="c-1" disableRefresh />);
    fireEvent.click(screen.getByRole("button", { name: "Review & approve" }));

    await answer("Send it again");

    await waitFor(() => expect(mocks.approve).toHaveBeenLastCalledWith({ contentId: "c-1", confirmResend: true }));
  });
});
