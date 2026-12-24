// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BannerControls } from "@/features/planner/banner-controls";
import type { AccountBannerDefaults, PostBannerOverrides } from "@/lib/banner/config";

const mocks = vi.hoisted(() => ({ save: vi.fn(), error: vi.fn() }));

vi.mock("@/app/(app)/planner/actions", () => ({ updatePlannerBannerConfig: mocks.save }));
vi.mock("@/components/providers/toast-provider", () => ({ useToast: () => ({ error: mocks.error }) }));

const accountDefaults: AccountBannerDefaults = {
  banners_enabled: true,
  banner_position: "right",
  banner_bg: "#a57626",
  banner_text_colour: "#ffffff",
};

const overrides = (text: string | null): PostBannerOverrides => ({
  banner_enabled: true,
  banner_text_override: text,
  banner_position: null,
  banner_bg: null,
  banner_text_colour: null,
});

const changed = vi.fn();
const controls = (text: string | null) => (
  <BannerControls contentItemId="c-1" status="scheduled" accountDefaults={accountDefaults} overrides={overrides(text)} onChanged={changed} />
);
const box = () => screen.getByRole("textbox", { name: "Custom overlay text" });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the strip text box", () => {
  it("saves nothing when the text was not changed", () => {
    render(controls("QUIZ"));

    fireEvent.blur(box());

    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("shows the newer text when the post is read again", () => {
    const view = render(controls("OLD"));

    view.rerender(controls("NEW"));
    fireEvent.blur(box());

    expect(box()).toHaveValue("NEW");
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("keeps what is being typed when the post is read again", () => {
    const view = render(controls("OLD"));
    fireEvent.change(box(), { target: { value: "Mine" } });

    view.rerender(controls("NEW"));

    expect(box()).toHaveValue("Mine");
  });

  it("asks for the post to be read again after a save", async () => {
    mocks.save.mockResolvedValue({ success: true });
    render(controls("OLD"));
    fireEvent.change(box(), { target: { value: "New" } });

    fireEvent.blur(box());

    await waitFor(() => expect(changed).toHaveBeenCalled());
  });

  it("gives the reason for a refusal and asks for the post to be read again", async () => {
    mocks.save.mockResolvedValue({ error: "This post has already been published." });
    render(controls("OLD"));
    fireEvent.change(box(), { target: { value: "New" } });

    fireEvent.blur(box());

    await waitFor(() => expect(changed).toHaveBeenCalled());
    expect(mocks.error).toHaveBeenCalledWith("This post has already been published.");
  });
});
