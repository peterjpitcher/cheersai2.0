/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

import { formatUkShortDateTime } from "@/lib/utils/date";

/**
 * What the Facebook and Instagram cards show.
 *
 * listConnectionSummaries is mocked and the whole server component rendered.
 * Because ConnectionCards is async (server component), we await its return value.
 */

// Mock child components that aren't relevant to token expiry display
vi.mock("@/features/connections/connection-oauth-button", () => ({
  ConnectionOAuthButton: () => <div data-testid="oauth-button" />,
}));

vi.mock("@/features/connections/connection-disconnect-button", () => ({
  ConnectionDisconnectButton: ({ provider }: { provider: string }) => (
    <div data-testid={`disconnect-button-${provider}`} />
  ),
}));

vi.mock("@/features/connections/change-page-button", () => ({
  ChangePageButton: ({ provider }: { provider: string }) => <div data-testid={`change-page-${provider}`} />,
}));

// Mock listConnectionSummaries
const mockListConnectionSummaries = vi.fn();
vi.mock("@/lib/connections/data", () => ({
  listConnectionSummaries: (...args: unknown[]) => mockListConnectionSummaries(...args),
}));

// Import after mocks are set up
const { ConnectionCards } = await import("./connection-cards");

function makeConnection(overrides: Record<string, unknown> = {}) {
  return {
    provider: "instagram" as const,
    status: "active" as const,
    ready: true,
    displayName: "Test Account",
    hasAccessToken: true,
    expiresAt: undefined,
    lastSyncedAt: undefined,
    metadata: { igBusinessId: "123" },
    metadataValid: true,
    metadataMissingKeys: [],
    issues: [],
    ...overrides,
  };
}

describe("ConnectionCards: what each card says", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("says who is connected, when it last posted and what to do, with no token or id talk", async () => {
    mockListConnectionSummaries.mockResolvedValue([
      makeConnection({ provider: "facebook", displayName: "The Anchor", lastPublishedAt: "2026-12-20T17:00:00.000Z" }),
    ]);

    const { container } = render(await ConnectionCards({ canManage: true }));

    expect(screen.getByText("Connected")).toBeDefined();
    expect(screen.getByText("The Anchor")).toBeDefined();
    expect(screen.getByText(formatUkShortDateTime("2026-12-20T17:00:00.000Z"))).toBeDefined();
    expect(screen.getByText("Nothing to do.")).toBeDefined();
    expect(container.textContent).not.toMatch(/token|Graph|\bID\b/i);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("says Not connected, not needs action, when nothing is stored", async () => {
    mockListConnectionSummaries.mockResolvedValue([
      makeConnection({ provider: "facebook", hasAccessToken: false, status: "needs_action" }),
    ]);

    render(await ConnectionCards({ canManage: true }));

    expect(screen.getByText("Not connected")).toBeDefined();
    expect(screen.getByText("Connect to start posting.")).toBeDefined();
  });

  it.each([
    ["needs_action", "Reconnect needed", "Reconnect so posts can go out again."],
    ["expiring", "Reconnect soon", "Reconnect soon so posts keep going out."],
  ])("shows %s in plain words", async (status, label, next) => {
    mockListConnectionSummaries.mockResolvedValue([makeConnection({ provider: "facebook", status })]);

    render(await ConnectionCards({ canManage: true }));

    expect(screen.getByText(label)).toBeDefined();
    expect(screen.getByText(next)).toBeDefined();
  });

  it("gives a member no buttons, and says who can act", async () => {
    mockListConnectionSummaries.mockResolvedValue([
      makeConnection({ provider: "facebook", hasAccessToken: false, status: "needs_action" }),
    ]);

    render(await ConnectionCards({ canManage: false }));

    expect(screen.queryByTestId("oauth-button")).toBeNull();
    expect(screen.getByText("Ask an owner to connect this.")).toBeDefined();
  });
});

describe("ConnectionCards: disconnect control", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("offers Disconnect only for a provider with a stored token", async () => {
    mockListConnectionSummaries.mockResolvedValue([
      makeConnection({ provider: "facebook", hasAccessToken: true }),
      makeConnection({ provider: "instagram", hasAccessToken: false, status: "needs_action" }),
    ]);

    const element = await ConnectionCards({ canManage: true });
    render(element);

    expect(screen.queryByTestId("disconnect-button-facebook")).not.toBeNull();
    expect(screen.queryByTestId("disconnect-button-instagram")).toBeNull();
  });

  it("never offers Disconnect to a member", async () => {
    mockListConnectionSummaries.mockResolvedValue([
      makeConnection({ provider: "facebook", hasAccessToken: true }),
    ]);

    const element = await ConnectionCards({ canManage: false });
    render(element);

    expect(screen.queryByTestId("disconnect-button-facebook")).toBeNull();
  });
});

describe("ConnectionCards: Change Page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  const facebookHint = "Uses the Page connected to Facebook. To change it, use Change Page on the Facebook card.";

  it("offers Change Page on the Facebook card, and keeps Instagram on Facebook's Page", async () => {
    mockListConnectionSummaries.mockResolvedValue([
      makeConnection({ provider: "facebook", hasAccessToken: true }),
      makeConnection({ provider: "instagram", hasAccessToken: true }),
    ]);

    render(await ConnectionCards({ canManage: true }));

    expect(screen.queryByTestId("change-page-facebook")).not.toBeNull();
    expect(screen.queryByTestId("change-page-instagram")).toBeNull();
    expect(screen.getByText(facebookHint)).toBeDefined();
  });

  it("offers Change Page on Instagram only while Facebook is not connected", async () => {
    mockListConnectionSummaries.mockResolvedValue([
      makeConnection({ provider: "facebook", hasAccessToken: false, status: "needs_action" }),
      makeConnection({ provider: "instagram", hasAccessToken: true }),
    ]);

    render(await ConnectionCards({ canManage: true }));

    expect(screen.queryByTestId("change-page-facebook")).toBeNull();
    expect(screen.queryByTestId("change-page-instagram")).not.toBeNull();
    expect(screen.queryByText(facebookHint)).toBeNull();
  });

  it("never offers Change Page to a member", async () => {
    mockListConnectionSummaries.mockResolvedValue([makeConnection({ provider: "facebook", hasAccessToken: true })]);

    render(await ConnectionCards({ canManage: false }));

    expect(screen.queryByTestId("change-page-facebook")).toBeNull();
  });
});
