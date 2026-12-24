// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApproveDraftButton } from "@/features/planner/approve-draft-button";

const mocks = vi.hoisted(() => ({
  approveDraftContent: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("@/app/(app)/planner/actions", () => ({ approveDraftContent: mocks.approveDraftContent }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: mocks.push }) }));
vi.mock("@/components/providers/toast-provider", () => ({ useToast: () => mocks.toast }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("<ApproveDraftButton />", () => {
  it("shows why unsaved edits could not be saved, and does not approve", async () => {
    render(
      <ApproveDraftButton
        contentId="content-1"
        onBeforeApprove={async () => ({ error: "Instagram allows up to 5 hashtags." })}
      />,
    );

    fireEvent.click(screen.getByRole("button"));

    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalled());
    expect(JSON.stringify(mocks.toast.error.mock.calls)).toContain("Instagram allows up to 5 hashtags.");
    expect(mocks.approveDraftContent).not.toHaveBeenCalled();
  });
});
