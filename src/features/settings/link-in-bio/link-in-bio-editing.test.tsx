// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/providers/toast-provider";
import {
  removeLinkInBioTile,
  setLinkInBioPublished,
  updateLinkInBioProfileSettings,
  upsertLinkInBioTileSettings,
} from "@/app/(app)/settings/actions";
import { LinkInBioProfileForm } from "@/features/settings/link-in-bio/link-in-bio-profile-form";
import { LinkInBioPublish } from "@/features/settings/link-in-bio/link-in-bio-publish";
import { LinkInBioTileManager } from "@/features/settings/link-in-bio/link-in-bio-tile-manager";
import type { LinkInBioProfile, LinkInBioTile } from "@/lib/link-in-bio/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/components/providers/auth-provider", () => ({ useAuth: () => ({ accountId: "account-1" }) }));
vi.mock("@/features/library/media-upload-panel", () => ({ MediaUploadPanel: () => null }));
vi.mock("@/app/(app)/settings/actions", () => ({
  removeLinkInBioTile: vi.fn(async () => ({ success: true })),
  reorderLinkInBioTilesSettings: vi.fn(),
  setLinkInBioPublished: vi.fn(async () => ({ success: true })),
  updateLinkInBioProfileSettings: vi.fn(async () => ({ success: true })),
  upsertLinkInBioTileSettings: vi.fn(async () => ({ success: true })),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const PICTURE = "33333333-3333-4333-8333-333333333333";

function tile(id: string, extra: Partial<LinkInBioTile> = {}): LinkInBioTile {
  return {
    id, accountId: "account-1", title: id === A ? "First" : "Second", subtitle: null, ctaLabel: "Go",
    ctaUrl: "https://example.test", mediaAssetId: null, tileType: "link", embedData: null, position: 0,
    enabled: true, createdAt: "2026-05-01", updatedAt: "2026-05-01", ...extra,
  };
}

const profile: LinkInBioProfile = {
  accountId: "account-1", slug: "the-anchor", displayName: "The Anchor", bio: null, logoUrl: "account-1/a/logo.png",
  heroMediaId: PICTURE, theme: {}, phoneNumber: null, whatsappNumber: null, bookingUrl: null, menuUrl: null,
  parkingUrl: null, directionsUrl: null, facebookUrl: null, instagramUrl: null, websiteUrl: null,
  template: "classic", fontFamily: "inter", isPublished: false, createdAt: "", updatedAt: "",
};

const withToasts = (node: React.ReactNode) => <ToastProvider>{node}</ToastProvider>;
const tiles = [tile(A, { subtitle: "First subtitle", mediaAssetId: PICTURE }), tile(B, { position: 1 })];
const type = (container: HTMLElement, name: string, value: string) =>
  fireEvent.change(container.querySelector(`[name="${name}"]`)!, { target: { value } });

describe("editing tiles", () => {
  it("adds a new tile after one was being edited, and leaves that one alone", async () => {
    const { container } = render(withToasts(<LinkInBioTileManager tiles={tiles} mediaAssets={[]} />));
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "New tile" }));
    type(container, "title", "Third");
    type(container, "ctaLabel", "Go");
    type(container, "ctaUrl", "https://third.test");
    fireEvent.click(screen.getByRole("button", { name: "Save tile" }));

    await waitFor(() => expect(upsertLinkInBioTileSettings).toHaveBeenCalled());
    const sent = vi.mocked(upsertLinkInBioTileSettings).mock.calls[0][0] as Record<string, unknown>;
    expect(sent.id).toBeUndefined();
    expect(sent.subtitle).toBeUndefined();
    expect(sent.mediaAssetId).toBeUndefined();
  });

  it("does not carry one tile's subtitle or picture to the next", async () => {
    render(withToasts(<LinkInBioTileManager tiles={tiles} mediaAssets={[]} />));
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[1]);
    fireEvent.click(screen.getByRole("button", { name: "Save tile" }));

    await waitFor(() => expect(upsertLinkInBioTileSettings).toHaveBeenCalled());
    const sent = vi.mocked(upsertLinkInBioTileSettings).mock.calls[0][0] as Record<string, unknown>;
    expect(sent.id).toBe(B);
    expect(sent.subtitle).toBeUndefined();
    expect(sent.mediaAssetId).toBeUndefined();
  });

  it("asks before deleting", async () => {
    render(withToasts(<LinkInBioTileManager tiles={tiles} mediaAssets={[]} />));
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[0]);
    expect(removeLinkInBioTile).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" }).at(-1)!);
    await waitFor(() => expect(removeLinkInBioTile).toHaveBeenCalledWith(A));
  });
});

describe("the page details", () => {
  it("keeps what is being typed when the page is read again", () => {
    const view = render(withToasts(<LinkInBioProfileForm profile={profile} mediaAssets={[]} />));
    type(view.container, "bio", "Half typed");
    view.rerender(withToasts(<LinkInBioProfileForm profile={{ ...profile, isPublished: true }} mediaAssets={[]} />));
    expect(view.container.querySelector<HTMLTextAreaElement>('[name="bio"]')?.value).toBe("Half typed");
  });

  it("removes the logo when asked to", async () => {
    render(withToasts(<LinkInBioProfileForm profile={{ ...profile, logoUrl: "https://example.test/logo.png" }} mediaAssets={[]} />));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await waitFor(() => expect(updateLinkInBioProfileSettings).toHaveBeenCalled());
    expect((vi.mocked(updateLinkInBioProfileSettings).mock.calls[0][0] as Record<string, unknown>).logoUrl).toBeUndefined();
  });

  it("shows a failed save as a failure, never as saved", async () => {
    vi.mocked(updateLinkInBioProfileSettings).mockResolvedValueOnce({ success: false, error: "That page address is already taken." });
    render(withToasts(<LinkInBioProfileForm profile={profile} mediaAssets={[]} />));
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    expect(await screen.findByText("That page address is already taken.")).toBeInTheDocument();
    expect(screen.queryByText(/saved/i)).not.toBeInTheDocument();
  });
});

describe("publishing", () => {
  it("publishes, and shows and copies the saved address", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(withToasts(<LinkInBioPublish profile={profile} />));
    expect(screen.getByText(/not published/)).toBeInTheDocument();
    expect(screen.getByText(/\/l\/the-anchor$/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/\/l\/the-anchor$/)));

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(setLinkInBioPublished).toHaveBeenCalledWith(true));
    expect(await screen.findByText("Page published")).toBeInTheDocument();
  });

  it("offers Unpublish for a page that is online, and says when it fails", async () => {
    vi.mocked(setLinkInBioPublished).mockResolvedValueOnce({ success: false, error: "Please try again." });
    render(withToasts(<LinkInBioPublish profile={{ ...profile, isPublished: true }} />));
    fireEvent.click(screen.getByRole("button", { name: "Unpublish" }));
    expect(await screen.findByText("Could not unpublish your page")).toBeInTheDocument();
    expect(screen.queryByText("Page unpublished")).not.toBeInTheDocument();
  });

  it("offers no Publish button until a page is saved", () => {
    render(withToasts(<LinkInBioPublish profile={null} />));
    expect(screen.queryByRole("button", { name: "Publish" })).not.toBeInTheDocument();
  });
});

describe("on a phone", () => {
  it("gives every button, select and text box a 44 px height, and text boxes 16 px type", () => {
    const { container } = render(
      withToasts(
        <>
          <LinkInBioPublish profile={profile} />
          <LinkInBioProfileForm profile={profile} mediaAssets={[]} />
          <LinkInBioTileManager tiles={tiles} mediaAssets={[]} />
        </>,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "New tile" }));

    const fields = container.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="color"]), textarea, select');
    for (const field of fields) {
      expect(field.className, field.outerHTML).toContain("text-base");
      expect(field.className, field.outerHTML).not.toContain("text-sm");
      if (field.tagName !== "TEXTAREA") expect(field.className, field.outerHTML).toContain("min-h-11");
    }
    for (const button of container.querySelectorAll("button")) {
      // The layout cards are far taller than 44 px; the two-way switch is sized by its wrapper.
      const sized = button.parentElement?.className.includes("[&_button]:min-h-11") || button.querySelector("p");
      if (!sized) expect(button.className, button.outerHTML).toContain("min-h-11");
    }
  });
});
