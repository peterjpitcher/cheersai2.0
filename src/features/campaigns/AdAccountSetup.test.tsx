/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const fetchAdAccountsMock = vi.hoisted(() => vi.fn());
const selectAdAccountMock = vi.hoisted(() => vi.fn());
const startAdsOAuthMock = vi.hoisted(() => vi.fn());
const disconnectAdAccountMock = vi.hoisted(() => vi.fn());
const replaceMock = vi.hoisted(() => vi.fn());
const refreshMock = vi.hoisted(() => vi.fn());
const toastErrorMock = vi.hoisted(() => vi.fn());
const toastSuccessMock = vi.hoisted(() => vi.fn());
const url = vi.hoisted(() => ({ query: "ads_step=select_account" }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: replaceMock,
    refresh: refreshMock,
  }),
  useSearchParams: () => new URLSearchParams(url.query),
}));

vi.mock("@/app/(app)/connections/actions-ads", () => ({
  disconnectAdAccount: disconnectAdAccountMock,
  fetchAdAccounts: fetchAdAccountsMock,
  selectAdAccount: selectAdAccountMock,
  startAdsOAuth: startAdsOAuthMock,
}));

vi.mock("@/components/providers/toast-provider", () => ({
  useToast: () => ({
    error: toastErrorMock,
    success: toastSuccessMock,
  }),
}));

import { AdAccountSetup } from "./AdAccountSetup";
import type { AdAccountSetupStatus } from "@/app/(app)/connections/actions-ads";

const baseStatus: AdAccountSetupStatus = {
  connected: true,
  setupComplete: false,
  tokenExpiringSoon: false,
  needsReconnect: false,
  metaPixelId: null,
  conversionEventName: "Purchase",
  conversionOptimisationEnabled: true,
  conversionReady: false,
  conversionIssues: [],
  conversionsApiConfigured: false,
};

describe("AdAccountSetup", () => {
  beforeEach(() => {
    fetchAdAccountsMock.mockResolvedValue({
      success: true,
      accounts: [
        {
          id: "act_111",
          name: "The Anchor",
          currency: "GBP",
          timezoneName: "Europe/London",
        },
        {
          id: "act_222",
          name: "Barons Paid Media",
          currency: "GBP",
          timezoneName: "Europe/London",
        },
      ],
    });
    selectAdAccountMock.mockResolvedValue({ success: true });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("selects only the clicked ad account and refreshes the clean connections route", async () => {
    let resolveSelection: ((result: { success: true }) => void) | undefined;
    selectAdAccountMock.mockImplementationOnce(
      () =>
        new Promise<{ success: true }>((resolve) => {
          resolveSelection = resolve;
        }),
    );

    render(<AdAccountSetup initialStatus={baseStatus} canManage />);

    await screen.findByText("The Anchor");
    await screen.findByText("Barons Paid Media");

    const buttons = screen.getAllByRole("button", { name: "Select" });
    fireEvent.click(buttons[1]);

    expect(screen.getByRole("button", { name: "Selecting..." })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Select" })).toHaveLength(1);

    await act(async () => {
      resolveSelection?.({ success: true });
    });

    await waitFor(() => {
      expect(selectAdAccountMock).toHaveBeenCalledWith("act_222");
    });
    expect(selectAdAccountMock).toHaveBeenCalledTimes(1);
    expect(toastSuccessMock).toHaveBeenCalledWith('Ad account "Barons Paid Media" selected');
    expect(replaceMock).toHaveBeenCalledWith("/connections");
    expect(refreshMock).toHaveBeenCalled();
  });
});

describe("AdAccountSetup: disconnect", () => {
  const connectedStatus: AdAccountSetupStatus = { ...baseStatus, setupComplete: true };
  beforeEach(() => {
    fetchAdAccountsMock.mockResolvedValue({ success: true, accounts: [] });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("offers Disconnect to owners only", () => {
    const { unmount } = render(<AdAccountSetup initialStatus={connectedStatus} canManage={false} />);
    expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
    unmount();

    render(<AdAccountSetup initialStatus={connectedStatus} canManage />);
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy();
  });

  it("offers Disconnect while an owner is still choosing an ad account", async () => {
    render(<AdAccountSetup initialStatus={baseStatus} canManage />);

    await screen.findByText("No ad accounts found on this Meta connection.");
    expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy();
  });

  /** Press Disconnect, then agree to the question it asks. */
  const disconnect = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect Meta Ads" }));
  };

  it.each(["Cancel", "Escape"])("does nothing when the owner answers with %s", async (answer) => {
    render(<AdAccountSetup initialStatus={connectedStatus} canManage />);
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));

    const dialog = await screen.findByRole("dialog", { name: "Disconnect Meta Ads?" });
    expect(dialog.textContent).toContain("Conversions API token");
    if (answer === "Escape") fireEvent.keyDown(dialog, { key: "Escape" });
    else fireEvent.click(screen.getByRole("button", { name: answer }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(disconnectAdAccountMock).not.toHaveBeenCalled();
  });

  it("disconnects and returns to the clean connections route", async () => {
    disconnectAdAccountMock.mockResolvedValue({ success: true });
    render(<AdAccountSetup initialStatus={connectedStatus} canManage />);

    await disconnect();

    await waitFor(() => expect(toastSuccessMock).toHaveBeenCalledWith("Meta Ads disconnected"));
    expect(disconnectAdAccountMock).toHaveBeenCalledTimes(1);
    expect(replaceMock).toHaveBeenCalledWith("/connections");
    expect(refreshMock).toHaveBeenCalled();
  });

  it("shows the refusal when campaigns are still running", async () => {
    const refusal = "Pause your running campaigns in Campaigns first, so spend cannot carry on after CheersAI loses access.";
    disconnectAdAccountMock.mockResolvedValue({ error: refusal });
    render(<AdAccountSetup initialStatus={connectedStatus} canManage />);

    await disconnect();

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith("Could not disconnect Meta Ads", { description: refusal }),
    );
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it("shows the failure in plain words, not the thrown text, when the server action throws", async () => {
    disconnectAdAccountMock.mockRejectedValue(new Error("network down"));
    render(<AdAccountSetup initialStatus={connectedStatus} canManage />);

    await disconnect();

    await waitFor(() =>
      expect(toastErrorMock).toHaveBeenCalledWith("Could not disconnect Meta Ads", { description: "Please try again." }),
    );
    expect(replaceMock).not.toHaveBeenCalled();
  });
});

describe("AdAccountSetup: reconnecting", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  const setUp = { ...baseStatus, setupComplete: true };

  it("always offers an owner Reconnect once set up", () => {
    render(<AdAccountSetup initialStatus={setUp} canManage />);
    expect(screen.getByRole("button", { name: "Reconnect" })).toBeTruthy();
  });

  it("says a dead sign-in needs reconnecting", () => {
    render(<AdAccountSetup initialStatus={{ ...setUp, connected: false, needsReconnect: true }} canManage />);
    expect(screen.getByText("Meta Ads: reconnect needed")).toBeTruthy();
  });

  it("gives a member no buttons", () => {
    fetchAdAccountsMock.mockResolvedValue({ success: true, accounts: [] });
    render(<AdAccountSetup initialStatus={{ ...setUp, needsReconnect: true }} canManage={false} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Ask an owner to reconnect Meta Ads.")).toBeTruthy();
  });
});


describe("AdAccountSetup: campaigns the app can no longer reach", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    url.query = "ads_step=select_account";
  });

  const setUp = { ...baseStatus, setupComplete: true };

  it("lets an owner confirm they are stopped, then signs in again saying so", async () => {
    url.query = "ads_error=confirm_stopped";
    startAdsOAuthMock.mockResolvedValue({ url: "#meta" });
    render(<AdAccountSetup initialStatus={setUp} canManage />);

    fireEvent.click(screen.getByRole("button", { name: "I have stopped them, carry on" }));
    const dialog = await screen.findByRole("dialog", { name: "Have you stopped them?" });
    expect(dialog.textContent).toContain("Ads Manager");
    expect(startAdsOAuthMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Yes, carry on" }));

    await waitFor(() => expect(startAdsOAuthMock).toHaveBeenCalledWith({ campaignsStopped: true }));
  });

  it("disconnects only after the same confirmation", async () => {
    disconnectAdAccountMock
      .mockResolvedValueOnce({ needsConfirmation: true, error: "Stop them in Ads Manager first." })
      .mockResolvedValueOnce({ success: true });
    render(<AdAccountSetup initialStatus={setUp} canManage />);

    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect Meta Ads" }));
    const second = await screen.findByRole("dialog", { name: "Are your campaigns stopped?" });
    expect(second.textContent).toContain("Stop them in Ads Manager first.");
    fireEvent.click(screen.getByRole("button", { name: "Disconnect anyway" }));

    await waitFor(() => expect(disconnectAdAccountMock).toHaveBeenLastCalledWith({ campaignsStopped: true }));
  });
});
