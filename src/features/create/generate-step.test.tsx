// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DateTime } from "luxon";
import { useState, type Dispatch, type SetStateAction } from "react";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";

import { generateContent, regenerateWithModifier } from "@/features/create/generate-client";
import { ToastProvider } from "@/components/providers/toast-provider";
import { GenerateStep } from "@/features/create/steps/generate-step";
import type { ContentBrief } from "@/features/create/schemas/content-schemas";
import type { SlotJob } from "@/lib/ai/slot-jobs";
import type { MediaAssetSummary } from "@/lib/library/data";
import type { ScheduleSlot, SlotGeneratedCopy } from "@/types/content";

vi.mock("@/app/(app)/connections/pinterest-wizard-actions", () => ({
  loadPinterestPinDefaults: vi.fn(async () => ({
    boards: [{ id: "111", name: "Menus" }],
    defaultBoardId: "111",
    websiteUrl: "https://example.test",
  })),
}));
vi.mock("@/features/create/generate-client", () => ({
  generateContent: vi.fn(),
  regenerateWithModifier: vi.fn(),
}));

/** Minimal AI response so handleGenerateAll completes without throwing */
/** The cards after every change the step asked for, starting from what it was given. */
function cardsAfter(changes: ReturnType<typeof vi.fn>, start: SlotGeneratedCopy[] = [], upTo?: number): SlotGeneratedCopy[] {
  return changes.mock.calls.slice(0, upTo).reduce(
    (cards: SlotGeneratedCopy[], [next]) => (typeof next === "function" ? next(cards) : next),
    start,
  );
}

function mockGenerateSuccess(): void {
  vi.mocked(generateContent).mockResolvedValue({
    data: {
      copy: {
        facebook: { body: "FB body" },
        instagram: { body: "IG body" },
      },
      warnings: [],
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mock only needs the shape the component reads
  } as any);
}

/** Library asset fixture that renders a preview image when attached */
function mediaAsset(id: string, overrides: Partial<MediaAssetSummary> = {}): MediaAssetSummary {
  return {
    id,
    fileName: `${id}.jpg`,
    mediaType: "image",
    tags: [],
    uploadedAt: "2026-06-01T00:00:00.000Z",
    storagePath: `media/${id}.jpg`,
    processedStatus: "ready",
    derivedVariants: {},
    aspectClass: "square",
    previewUrl: `https://example.com/${id}.jpg`,
    previewShape: "square",
    ...overrides,
  };
}

/**
 * Library asset with a ready 1080x1920 crop, which is what a story card needs
 * to preview an overlay against the image that will actually publish.
 */
function storyReadyAsset(id: string, overrides: Partial<MediaAssetSummary> = {}): MediaAssetSummary {
  return mediaAsset(id, {
    derivedVariants: { story: `derived/${id}/story.jpg` },
    storyPreviewUrl: `https://example.com/${id}-story.jpg`,
    ...overrides,
  });
}

// A card refuses a time that has passed, so the clock is set before the slots used here.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-05-20T09:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("<GenerateStep />", () => {
  it("shows one editable final publish preview per platform", () => {
    const onSlotCopiesChange = vi.fn();
    const slotCopies: SlotGeneratedCopy[] = [
      {
        slotKey: "slot-1",
        scheduledAt: "2026-06-01T16:00:00.000Z",
        status: "ready",
        copy: {
          facebook: {
            body: "Generated Facebook body",
            ctaText: "Book now",
            hashtags: ["#PubNight"],
          },
          instagram: {
            body: "Generated Instagram body",
            linkInBioLine: "Link in bio to book",
            hashtags: ["#PubNight"],
          },
        },
      },
    ];

    render(
      <ToastProvider>
        <GenerateStep
          contentId="draft-1"
          contentBrief={{
            contentType: "event",
            platforms: ["facebook", "instagram"],
            ctaLinks: {
              facebook: "https://example.com/fb",
              instagram: "https://example.com/ig",
            },
          } as unknown as ContentBrief}
          selectedSlots={[{
            key: "slot-1",
            date: "2026-06-01",
            time: "17:00",
            source: "manual",
          }]}
          generatedSlotCopies={slotCopies}
          onSlotCopiesChange={onSlotCopiesChange}
          selectedMediaIds={[]}
          publishMode="schedule"
          isContextStale={false}
          onGeneratedWithContext={vi.fn()}
          onSaveDraft={vi.fn()}
          onScheduleAll={vi.fn()}
          onQueueAll={vi.fn()}
          isSubmitting={false}
          accountId="acc-1"
          libraryItems={[]}
          bannerDefaults={null}
        />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Mon 1 Jun, 17:00/i }));

    expect(screen.queryByText("Body")).not.toBeInTheDocument();
    expect(screen.queryByText("Hashtags")).not.toBeInTheDocument();
    expect(screen.queryByText("CTA")).not.toBeInTheDocument();

    const previews = screen.getAllByLabelText("Final publish preview") as HTMLTextAreaElement[];
    expect(previews).toHaveLength(2);
    expect(previews[0].value).toContain("Book now: https://example.com/fb");

    fireEvent.change(previews[0], { target: { value: "Edited final Facebook post" } });

    const updatedCopies = cardsAfter(onSlotCopiesChange, slotCopies);
    expect(updatedCopies[0].copy?.facebook.publishBodyOverride).toBe("Edited final Facebook post");
  });

  it("prepares story slots without generating written content", async () => {
    const onSlotCopiesChange = vi.fn();
    const onGeneratedWithContext = vi.fn();

    render(
      <ToastProvider>
        <GenerateStep
          contentId="draft-1"
          contentBrief={{
            contentType: "story",
            title: "Weekend story",
            platforms: ["facebook", "instagram"],
          } as unknown as ContentBrief}
          selectedSlots={[
            {
              key: "story-slot-1",
              date: "2026-06-01",
              time: "07:00",
              source: "manual",
            },
            {
              key: "story-slot-2",
              date: "2026-06-02",
              time: "07:00",
              source: "manual",
            },
          ]}
          generatedSlotCopies={[]}
          onSlotCopiesChange={onSlotCopiesChange}
          selectedMediaIds={["media-1"]}
          publishMode="schedule"
          isContextStale={false}
          onGeneratedWithContext={onGeneratedWithContext}
          onSaveDraft={vi.fn()}
          onScheduleAll={vi.fn()}
          onQueueAll={vi.fn()}
          isSubmitting={false}
          accountId="acc-1"
          libraryItems={[]}
          bannerDefaults={null}
        />
      </ToastProvider>,
    );

    expect(screen.queryByRole("button", { name: /generate/i })).not.toBeInTheDocument();

    await waitFor(() => expect(onSlotCopiesChange).toHaveBeenCalled());

    const storyCopies = cardsAfter(onSlotCopiesChange);
    expect(storyCopies).toHaveLength(2);
    expect(storyCopies.every((copy) => copy.status === "ready" && copy.approved === true)).toBe(true);
    // No words are kept for a story: the empty copy is made when it is sent.
    expect(storyCopies.every((copy) => copy.copy === null && copy.storyOnly === true)).toBe(true);
    expect(generateContent).not.toHaveBeenCalled();
    expect(onGeneratedWithContext).toHaveBeenCalledWith({
      mediaIds: ["media-1"],
      slots: [
        { key: "story-slot-1", date: "2026-06-01", time: "07:00", label: undefined },
        { key: "story-slot-2", date: "2026-06-02", time: "07:00", label: undefined },
      ],
    });
  });

  it("prepares story-only event campaign slots without generating written content", async () => {
    const onSlotCopiesChange = vi.fn();

    render(
      <ToastProvider>
        <GenerateStep
          contentId="draft-1"
          contentBrief={{
            contentType: "event",
            title: "Quiz Night",
            eventName: "Quiz Night",
            eventDate: "2026-06-15",
            eventTime: "19:00",
            platforms: ["facebook", "instagram"],
            placements: ["story"],
          } as unknown as ContentBrief}
          selectedSlots={[
            {
              key: "event-story-slot-1",
              date: "2026-06-14",
              time: "07:00",
              source: "manual",
            },
          ]}
          generatedSlotCopies={[]}
          onSlotCopiesChange={onSlotCopiesChange}
          selectedMediaIds={["media-1"]}
          publishMode="schedule"
          isContextStale={false}
          onGeneratedWithContext={vi.fn()}
          onSaveDraft={vi.fn()}
          onScheduleAll={vi.fn()}
          onQueueAll={vi.fn()}
          isSubmitting={false}
          accountId="acc-1"
          libraryItems={[]}
          bannerDefaults={null}
        />
      </ToastProvider>,
    );

    expect(screen.queryByRole("button", { name: /generate/i })).not.toBeInTheDocument();

    await waitFor(() => expect(onSlotCopiesChange).toHaveBeenCalled());

    const storyCopies = cardsAfter(onSlotCopiesChange);
    expect(storyCopies).toHaveLength(1);
    expect(storyCopies[0].status).toBe("ready");
    expect(storyCopies[0].approved).toBe(true);
    expect(storyCopies[0].storyOnly).toBe(true);
    expect(storyCopies[0].copy).toBeNull();
    expect(generateContent).not.toHaveBeenCalled();
  });

  // Regression (ASR media inherit): generating BEFORE media is attached must
  // not freeze the slot at an empty array — it should stay `undefined` so the
  // render/publish paths inherit the latest wizard selection. See defect log
  // entry for the per-slot media `??` bug.
  it("seeds slot media as undefined (inherit) when generating before media is attached", async () => {
    mockGenerateSuccess();
    const onSlotCopiesChange = vi.fn();

    render(
      <ToastProvider>
        <GenerateStep
          contentId="draft-1"
          contentBrief={{
            contentType: "event",
            platforms: ["facebook", "instagram"],
          } as unknown as ContentBrief}
          selectedSlots={[{ key: "slot-1", date: "2026-06-01", time: "17:00", source: "manual" }]}
          generatedSlotCopies={[]}
          onSlotCopiesChange={onSlotCopiesChange}
          selectedMediaIds={[]}
          publishMode="schedule"
          isContextStale={false}
          onGeneratedWithContext={vi.fn()}
          onSaveDraft={vi.fn()}
          onScheduleAll={vi.fn()}
          onQueueAll={vi.fn()}
          isSubmitting={false}
          accountId="acc-1"
          libraryItems={[]}
          bannerDefaults={null}
        />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /generate content/i }));

    // First call is the synchronous seed of all slots.
    const seeded = cardsAfter(onSlotCopiesChange, [], 1);
    expect(seeded).toHaveLength(1);
    expect(seeded[0].mediaIds).toBeUndefined();

    await waitFor(() => expect(generateContent).toHaveBeenCalled());
  });

  it("preserves an explicit per-slot media choice across Regenerate All", async () => {
    mockGenerateSuccess();
    const onSlotCopiesChange = vi.fn();
    const existing: SlotGeneratedCopy[] = [
      {
        slotKey: "slot-1",
        scheduledAt: "2026-06-01T16:00:00.000Z",
        status: "ready",
        mediaIds: ["media-9"],
        copy: {
          facebook: { body: "FB" },
          instagram: { body: "IG" },
        },
      },
    ];

    render(
      <ToastProvider>
        <GenerateStep
          contentId="draft-1"
          contentBrief={{
            contentType: "event",
            platforms: ["facebook", "instagram"],
          } as unknown as ContentBrief}
          selectedSlots={[{ key: "slot-1", date: "2026-06-01", time: "17:00", source: "manual" }]}
          generatedSlotCopies={existing}
          onSlotCopiesChange={onSlotCopiesChange}
          selectedMediaIds={["media-1"]}
          publishMode="schedule"
          isContextStale={false}
          onGeneratedWithContext={vi.fn()}
          onSaveDraft={vi.fn()}
          onScheduleAll={vi.fn()}
          onQueueAll={vi.fn()}
          isSubmitting={false}
          accountId="acc-1"
          libraryItems={[]}
          bannerDefaults={null}
        />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /regenerate all/i }));

    const seeded = cardsAfter(onSlotCopiesChange, existing, 1);
    expect(seeded[0].mediaIds).toEqual(["media-9"]);

    await waitFor(() => expect(generateContent).toHaveBeenCalled());
  });

  it("inherits the wizard media selection when a slot's media is undefined", () => {
    const slotCopies: SlotGeneratedCopy[] = [
      {
        slotKey: "slot-1",
        scheduledAt: "2026-06-01T16:00:00.000Z",
        status: "ready",
        mediaIds: undefined,
        copy: {
          facebook: { body: "FB" },
          instagram: { body: "IG" },
        },
      },
    ];

    render(
      <ToastProvider>
        <GenerateStep
          contentId="draft-1"
          contentBrief={{
            contentType: "event",
            platforms: ["facebook", "instagram"],
          } as unknown as ContentBrief}
          selectedSlots={[{ key: "slot-1", date: "2026-06-01", time: "17:00", source: "manual" }]}
          generatedSlotCopies={slotCopies}
          onSlotCopiesChange={vi.fn()}
          selectedMediaIds={["media-1"]}
          publishMode="schedule"
          isContextStale={false}
          onGeneratedWithContext={vi.fn()}
          onSaveDraft={vi.fn()}
          onScheduleAll={vi.fn()}
          onQueueAll={vi.fn()}
          isSubmitting={false}
          accountId="acc-1"
          libraryItems={[mediaAsset("media-1")]}
          bannerDefaults={null}
        />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Mon 1 Jun, 17:00/i }));

    expect(screen.getAllByRole("img").length).toBeGreaterThan(0);
    expect(screen.queryByText("No media attached")).not.toBeInTheDocument();
  });

  it("keeps a slot empty when its media is an explicit empty array", () => {
    const slotCopies: SlotGeneratedCopy[] = [
      {
        slotKey: "slot-1",
        scheduledAt: "2026-06-01T16:00:00.000Z",
        status: "ready",
        mediaIds: [],
        copy: {
          facebook: { body: "FB" },
          instagram: { body: "IG" },
        },
      },
    ];

    render(
      <ToastProvider>
        <GenerateStep
          contentId="draft-1"
          contentBrief={{
            contentType: "event",
            platforms: ["facebook", "instagram"],
          } as unknown as ContentBrief}
          selectedSlots={[{ key: "slot-1", date: "2026-06-01", time: "17:00", source: "manual" }]}
          generatedSlotCopies={slotCopies}
          onSlotCopiesChange={vi.fn()}
          selectedMediaIds={["media-1"]}
          publishMode="schedule"
          isContextStale={false}
          onGeneratedWithContext={vi.fn()}
          onSaveDraft={vi.fn()}
          onScheduleAll={vi.fn()}
          onQueueAll={vi.fn()}
          isSubmitting={false}
          accountId="acc-1"
          libraryItems={[mediaAsset("media-1")]}
          bannerDefaults={null}
        />
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Mon 1 Jun, 17:00/i }));

    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getAllByText("No media attached").length).toBeGreaterThan(0);
  });

  // -------------------------------------------------------------------------
  // Per-post image overlay (opt-in)
  // -------------------------------------------------------------------------

  function readySlot(overrides: Partial<SlotGeneratedCopy> = {}): SlotGeneratedCopy {
    return {
      slotKey: "slot-1",
      scheduledAt: "2026-06-01T16:00:00.000Z",
      status: "ready",
      mediaIds: ["media-1"],
      copy: {
        facebook: { body: "FB body" },
        instagram: { body: "IG body" },
      },
      ...overrides,
    };
  }

  function renderOverlayStep(
    slotCopies: SlotGeneratedCopy[],
    onSlotCopiesChange = vi.fn(),
    options: { brief?: Record<string, unknown>; libraryItems?: MediaAssetSummary[] } = {},
  ) {
    render(
      <ToastProvider>
        <GenerateStep
          contentId="draft-1"
          contentBrief={{
            contentType: "event",
            platforms: ["facebook"],
            ctaLinks: { facebook: "https://example.com/fb" },
            ...options.brief,
          } as unknown as ContentBrief}
          selectedSlots={[{ key: "slot-1", date: "2026-06-01", time: "17:00", source: "manual" }]}
          generatedSlotCopies={slotCopies}
          onSlotCopiesChange={onSlotCopiesChange}
          selectedMediaIds={["media-1"]}
          publishMode="schedule"
          isContextStale={false}
          onGeneratedWithContext={vi.fn()}
          onSaveDraft={vi.fn()}
          onScheduleAll={vi.fn()}
          onQueueAll={vi.fn()}
          isSubmitting={false}
          accountId="acc-1"
          libraryItems={options.libraryItems ?? [mediaAsset("media-1")]}
          bannerDefaults={null}
        />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Mon 1 Jun, 17:00/i }));
    return onSlotCopiesChange;
  }

  it("shows an empty overlay input and no overlay strip when no text is set", () => {
    renderOverlayStep([readySlot()]);
    const input = screen.getByLabelText("Image overlay (optional)") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(document.querySelector("[data-banner-overlay]")).toBeNull();
  });

  it("previews the overlay strip and fills the input when overlay text is set", () => {
    renderOverlayStep([readySlot({ bannerTextOverride: "£5 PINTS" })]);
    const input = screen.getByLabelText("Image overlay (optional)") as HTMLInputElement;
    expect(input.value).toBe("£5 PINTS");
    expect(document.querySelector("[data-banner-overlay]")).not.toBeNull();
  });

  it("disables Approve and shows an error when overlay text is invalid", () => {
    renderOverlayStep([readySlot({ bannerTextOverride: "QUIZ \u{1F389}" })]);
    expect(screen.getByText(/Overlay text can only use/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Approve this post/i })).toBeDisabled();
  });

  it("records typed overlay text via onSlotCopiesChange", () => {
    const onSlotCopiesChange = renderOverlayStep([readySlot()]);
    fireEvent.change(screen.getByLabelText("Image overlay (optional)"), {
      target: { value: "quiz night" },
    });
    expect(cardsAfter(onSlotCopiesChange, [readySlot()])[0].bannerTextOverride).toBe("quiz night");
  });

  // -------------------------------------------------------------------------
  // Story cards: overlay input and 9:16 preview
  // -------------------------------------------------------------------------

  const STORY_SLOT = {
    key: "story-slot-1",
    date: "2026-06-01",
    time: "07:00",
    source: "manual" as const,
  };

  /**
   * Mirrors slotToIso inside the component. A seeded story copy has to match
   * what the auto-seed effect would compute, otherwise the effect rebuilds the
   * slots and re-expands the card, which would fight the explicit expand click.
   */
  function slotIso(date: string, time: string): string {
    return DateTime.fromISO(`${date}T${time}`, { zone: "Europe/London" }).toISO()!;
  }

  function storySlotCopy(overrides: Partial<SlotGeneratedCopy> = {}): SlotGeneratedCopy {
    return {
      slotKey: STORY_SLOT.key,
      scheduledAt: slotIso(STORY_SLOT.date, STORY_SLOT.time),
      status: "ready",
      approved: true,
      storyOnly: true,
      warnings: [],
      mediaIds: ["media-1"],
      copy: {
        facebook: { body: "" },
        instagram: { body: "" },
      },
      ...overrides,
    };
  }

  interface StoryWizardOptions {
    brief?: Record<string, unknown>;
    slotCopies?: SlotGeneratedCopy[];
    libraryItems?: MediaAssetSummary[];
    onSlotCopiesChange?: Dispatch<SetStateAction<SlotGeneratedCopy[]>>;
  }

  function storyWizard(options: StoryWizardOptions = {}) {
    return (
      <ToastProvider>
        <GenerateStep
          contentId="draft-1"
          contentBrief={{
            contentType: "story",
            title: "Weekend story",
            platforms: ["facebook", "instagram"],
            ...options.brief,
          } as unknown as ContentBrief}
          selectedSlots={[STORY_SLOT]}
          generatedSlotCopies={options.slotCopies ?? [storySlotCopy()]}
          onSlotCopiesChange={options.onSlotCopiesChange ?? vi.fn()}
          selectedMediaIds={["media-1"]}
          publishMode="schedule"
          isContextStale={false}
          onGeneratedWithContext={vi.fn()}
          onSaveDraft={vi.fn()}
          onScheduleAll={vi.fn()}
          onQueueAll={vi.fn()}
          isSubmitting={false}
          accountId="acc-1"
          libraryItems={options.libraryItems ?? [storyReadyAsset("media-1")]}
          bannerDefaults={null}
        />
      </ToastProvider>
    );
  }

  /** Renders a single-slot story wizard and expands the card. */
  function renderStoryWizard(options: StoryWizardOptions = {}) {
    const utils = render(storyWizard(options));
    fireEvent.click(screen.getByRole("button", { name: /Mon 1 Jun, 07:00/i }));
    return utils;
  }

  it("shows an enabled overlay input on a story slot", () => {
    renderStoryWizard();
    // Story slots are force-approved by the auto-seed effect, so the input must
    // not be gated on approval or it would be permanently read-only.
    expect(screen.getByLabelText("Image overlay (optional)")).toBeEnabled();
  });

  it("records typed story overlay text via onSlotCopiesChange", () => {
    const onSlotCopiesChange = vi.fn();
    renderStoryWizard({ onSlotCopiesChange });

    fireEvent.change(screen.getByLabelText("Image overlay (optional)"), {
      target: { value: "£5 PINTS" },
    });

    const updated = cardsAfter(onSlotCopiesChange, [storySlotCopy()]);
    expect(updated[0].bannerTextOverride).toBe("£5 PINTS");
  });

  it("offers the automatic date label on an event story slot", () => {
    renderStoryWizard({
      brief: {
        contentType: "event",
        title: "Quiz Night",
        eventName: "Quiz Night",
        eventDate: "2026-06-15",
        eventTime: "19:00",
        placements: ["story"],
      },
    });

    const input = screen.getByLabelText("Image overlay (optional)") as HTMLInputElement;
    expect(input.placeholder).toMatch(/^Auto: .+, type to override$/);
  });

  it("previews the overlay over the story crop, not the feed image", () => {
    renderStoryWizard({ slotCopies: [storySlotCopy({ bannerTextOverride: "QUIZ" })] });

    const image = screen.getByAltText("Story media");
    expect(image).toHaveAttribute("src", "https://example.com/media-1-story.jpg");
    expect(document.querySelector("[data-banner-overlay]")).not.toBeNull();
  });

  it("previews the plain story crop when no overlay text is set", () => {
    renderStoryWizard();

    expect(screen.getByAltText("media-1.jpg")).toHaveAttribute(
      "src",
      "https://example.com/media-1-story.jpg",
    );
    expect(document.querySelector("[data-banner-overlay]")).toBeNull();
  });

  it("shows a not-ready state when the image has no story crop", () => {
    renderStoryWizard({ libraryItems: [mediaAsset("media-1")] });

    expect(screen.getByText(/story crop not ready/i)).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // Story readiness: the card must not claim ready in states the server rejects
  // -------------------------------------------------------------------------

  it("shows the ready badge and enables scheduling when the story crop exists", () => {
    renderStoryWizard();

    expect(screen.getByText(/Story media ready to schedule/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Schedule stories/i })).toBeEnabled();
  });

  it("blocks scheduling and names the problem when the image has no story crop", () => {
    renderStoryWizard({ libraryItems: [mediaAsset("media-1")] });

    expect(screen.queryByText(/Story media ready to schedule/i)).not.toBeInTheDocument();
    expect(screen.getByText(/no 9:16 story crop/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Schedule stories/i })).toBeDisabled();
  });

  it("blocks scheduling when the attached media is a video", () => {
    renderStoryWizard({ libraryItems: [mediaAsset("media-1", { mediaType: "video" })] });

    expect(screen.queryByText(/Story media ready to schedule/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Stories need an image/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Schedule stories/i })).toBeDisabled();
  });

  it("blocks scheduling when more than one image is attached", () => {
    renderStoryWizard({
      slotCopies: [storySlotCopy({ mediaIds: ["media-1", "media-2"] })],
      libraryItems: [storyReadyAsset("media-1"), storyReadyAsset("media-2")],
    });

    expect(screen.queryByText(/Story media ready to schedule/i)).not.toBeInTheDocument();
    expect(screen.getByText(/single image/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Schedule stories/i })).toBeDisabled();
  });

  it("blocks scheduling when no media is attached", () => {
    renderStoryWizard({
      slotCopies: [storySlotCopy({ mediaIds: [] })],
      libraryItems: [],
    });

    expect(screen.queryByText(/Story media ready to schedule/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Schedule stories/i })).toBeDisabled();
  });

  it("keeps story overlay text when the auto-seed effect rebuilds the slot", async () => {
    const onSlotCopiesChange = vi.fn();
    render(
      storyWizard({
        onSlotCopiesChange,
        // A stale scheduledAt is what a schedule change looks like to the
        // auto-seed effect: the signature differs, so it rebuilds every slot
        // from scratch. Typed overlay text must survive that rebuild.
        slotCopies: [
          storySlotCopy({
            scheduledAt: slotIso(STORY_SLOT.date, "06:00"),
            bannerTextOverride: "£5 PINTS",
          }),
        ],
      }),
    );

    await waitFor(() => expect(onSlotCopiesChange).toHaveBeenCalled());

    const rebuilt = cardsAfter(onSlotCopiesChange, [storySlotCopy()]);
    expect(rebuilt[0].scheduledAt).toBe(slotIso(STORY_SLOT.date, STORY_SLOT.time));
    expect(rebuilt[0].bannerTextOverride).toBe("£5 PINTS");
  });

  // -------------------------------------------------------------------------
  // Mixed feed and story briefs
  // -------------------------------------------------------------------------

  it("shows a story preview alongside the feed preview for mixed placements", () => {
    renderOverlayStep([readySlot({ bannerTextOverride: "QUIZ" })], vi.fn(), {
      brief: { placements: ["feed", "story"] },
      libraryItems: [storyReadyAsset("media-1")],
    });

    const storyPreview = screen.getByTestId("story-preview");
    expect(storyPreview).toBeInTheDocument();
    expect(storyPreview.querySelector("[data-media-placement='story']")).not.toBeNull();
    // One text field drives both previews: mixed placements share one overlay.
    expect(screen.getAllByLabelText("Image overlay (optional)")).toHaveLength(1);
    expect(screen.getByAltText("Story media")).toHaveAttribute(
      "src",
      "https://example.com/media-1-story.jpg",
    );
  });

  it("does not show a story preview for a feed-only brief", () => {
    renderOverlayStep([readySlot({ bannerTextOverride: "QUIZ" })], vi.fn(), {
      libraryItems: [storyReadyAsset("media-1")],
    });

    expect(screen.queryByTestId("story-preview")).not.toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // Event campaigns: slots written in send order, each with its plan (B3)
  // -------------------------------------------------------------------------

  const CAMPAIGN_BRIEF = {
    contentType: "event",
    title: "Disco Night Music Bingo",
    eventName: "Disco Night Music Bingo",
    eventDate: "2026-11-13",
    eventTime: "19:00",
    prompt: "Two rounds of 70s disco.",
    platforms: ["facebook", "instagram"],
    placements: ["feed"],
    facts: { host: "Jo" },
  };

  // Listed out of order: the wizard writes them in the order they go out.
  const CAMPAIGN_SLOTS: ScheduleSlot[] = [
    { key: "day", date: "2026-11-13", time: "07:00", source: "manual" },
    { key: "launch", date: "2026-10-30", time: "07:00", source: "manual" },
    { key: "last", date: "2026-11-11", time: "07:00", source: "manual" },
    { key: "host", date: "2026-11-08", time: "07:00", source: "manual" },
    { key: "week", date: "2026-11-06", time: "07:00", source: "manual" },
  ];

  /** Keeps the copies in state, as the wizard does, so the cards show what was written. */
  function CampaignHarness({
    brief,
    slots,
    initialCopies = [],
    libraryItems = [],
    selectedMediaIds = [],
    onCopies,
  }: {
    brief: Record<string, unknown>;
    slots: ScheduleSlot[];
    initialCopies?: SlotGeneratedCopy[];
    libraryItems?: MediaAssetSummary[];
    selectedMediaIds?: string[];
    onCopies?: (copies: SlotGeneratedCopy[]) => void;
  }) {
    const [copies, setCopies] = useState<SlotGeneratedCopy[]>(initialCopies);
    return (
      <ToastProvider>
        <GenerateStep
          contentId="draft-1"
          contentBrief={brief as unknown as ContentBrief}
          selectedSlots={slots}
          generatedSlotCopies={copies}
          onSlotCopiesChange={(next) => {
            setCopies((current) => {
              const cards = typeof next === "function" ? next(current) : next;
              onCopies?.(cards);
              return cards;
            });
          }}
          selectedMediaIds={selectedMediaIds}
          publishMode="schedule"
          isContextStale={false}
          onGeneratedWithContext={vi.fn()}
          onSaveDraft={vi.fn()}
          onScheduleAll={vi.fn()}
          onQueueAll={vi.fn()}
          isSubmitting={false}
          accountId="acc-1"
          libraryItems={libraryItems}
          bannerDefaults={null}
        />
      </ToastProvider>
    );
  }

  /** Numbers each write and records how many were in flight at once. */
  function mockNumberedWrites(): { maxInFlight: () => number } {
    let calls = 0;
    let inFlight = 0;
    let max = 0;
    vi.mocked(generateContent).mockImplementation(async () => {
      const n = ++calls;
      inFlight += 1;
      max = Math.max(max, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 0));
      inFlight -= 1;
      return {
        data: {
          copy: {
            facebook: { body: `Facebook opening ${n}! Which round ${n}?` },
            instagram: { body: `Instagram opening ${n}. Book now.` },
          },
          warnings: [],
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mock only needs the shape the component reads
      } as any;
    });
    return { maxInFlight: () => max };
  }

  it("writes an event campaign's first post alone, then the rest side by side, each with its plan", async () => {
    const writes = mockNumberedWrites();
    render(<CampaignHarness brief={CAMPAIGN_BRIEF} slots={CAMPAIGN_SLOTS} />);

    fireEvent.click(screen.getByRole("button", { name: /generate all \(5\)/i }));
    await waitFor(() => expect(screen.getAllByText(/^Job:/)).toHaveLength(5));

    expect(writes.maxInFlight()).toBe(4);
    const contexts = vi.mocked(generateContent).mock.calls.map((call) => call[2]);
    expect(contexts.map((context) => context?.scheduledAt)).toEqual(
      ["2026-10-30", "2026-11-06", "2026-11-08", "2026-11-11", "2026-11-13"].map((date) => slotIso(date, "07:00")),
    );
    expect(contexts.map((context) => context?.campaign?.job)).toEqual([
      "announce",
      "how_it_works",
      "meet_the_host",
      "last_call",
      "tonight",
    ]);
    expect(contexts[0]?.campaign).toEqual({
      job: "announce",
      position: 1,
      total: 5,
      earlierOpenings: [],
      earlierQuestions: [],
      allowQuestion: false,
    });
    expect(contexts.map((context) => context?.campaign?.allowQuestion)).toEqual([false, true, false, true, false]);

    // Each card shows its job above its copy.
    expect(screen.getAllByText(/^Job:/).map((line) => line.textContent)).toEqual([
      "Job: Announce",
      "Job: How it works",
      "Job: Meet the host",
      "Job: Last call",
      "Job: Tonight",
    ]);
  });

  it("tells a post that starts later how the finished ones opened", async () => {
    mockNumberedWrites();
    const slots = Array.from({ length: 8 }, (_, index): ScheduleSlot => ({
      key: `s${index}`,
      date: `2026-10-${String(20 + index)}`,
      time: "07:00",
      source: "manual",
    }));
    render(<CampaignHarness brief={CAMPAIGN_BRIEF} slots={slots} />);

    fireEvent.click(screen.getByRole("button", { name: /generate all \(8\)/i }));
    await waitFor(() => expect(screen.getAllByText(/^Job:/)).toHaveLength(8));

    expect(vi.mocked(generateContent).mock.calls.at(-1)?.[2]?.campaign?.earlierOpenings).toContain("Facebook opening 1!");
  });

  function writtenSlot(key: string, date: string, body: string, job: SlotJob): SlotGeneratedCopy {
    return {
      slotKey: key,
      scheduledAt: slotIso(date, "07:00"),
      status: "ready",
      copy: { facebook: { body }, instagram: { body } },
      job,
    };
  }

  it("rewrites one slot knowing how every other slot in the campaign opened", async () => {
    const rewritten = {
      data: {
        copy: { facebook: { body: "A new second post." }, instagram: { body: "A new second post." } },
        warnings: [],
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mock only needs the shape the component reads
    } as any;
    vi.mocked(generateContent).mockResolvedValue(rewritten);
    vi.mocked(regenerateWithModifier).mockResolvedValue(rewritten);
    render(
      <CampaignHarness
        brief={CAMPAIGN_BRIEF}
        slots={CAMPAIGN_SLOTS}
        initialCopies={[
          writtenSlot("launch", "2026-10-30", "Disco is back on Friday 13th November! Which decade suits you?", "announce"),
          writtenSlot("week", "2026-11-06", "Two rounds of 70s hits, prizes each round.", "how_it_works"),
          writtenSlot("host", "2026-11-08", "Jo is on the mic for the night. Fancy a dance?", "meet_the_host"),
          writtenSlot("last", "2026-11-11", "Tables are filling up for Friday.", "last_call"),
          writtenSlot("day", "2026-11-13", "Doors open at half six tonight.", "tonight"),
        ]}
      />,
    );
    // Every other post, the later ones as well as the earlier.
    const expectedPlan = {
      job: "how_it_works",
      position: 2,
      total: 5,
      earlierOpenings: [
        "Disco is back on Friday 13th November!",
        "Jo is on the mic for the night.",
        "Tables are filling up for Friday.",
        "Doors open at half six tonight.",
      ],
      earlierQuestions: ["Which decade suits you?", "Fancy a dance?"],
      allowQuestion: true,
    };

    fireEvent.click(screen.getByRole("button", { name: /Fri 6 Nov, 07:00/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Regenerate$/ }));
    await waitFor(() => expect(generateContent).toHaveBeenCalledTimes(1));
    expect(vi.mocked(generateContent).mock.calls[0][2]?.campaign).toEqual(expectedPlan);

    // A refine chip rewrites with the same plan.
    await waitFor(() => expect(screen.getByRole("button", { name: "Make shorter" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Make shorter" }));
    await waitFor(() => expect(regenerateWithModifier).toHaveBeenCalledTimes(1));
    const [, , modifier, context] = vi.mocked(regenerateWithModifier).mock.calls[0];
    expect(modifier).toBe("Make the copy shorter and more concise.");
    expect(context?.campaign).toEqual(expectedPlan);
    await waitFor(() => expect(screen.getByText(/^Job:/)).toHaveTextContent("Job: How it works"));
  });

  it("writes other posts without a plan or a job", async () => {
    const writes = mockNumberedWrites();
    render(
      <CampaignHarness
        brief={{ contentType: "promotion", title: "Two for one pizzas", platforms: ["facebook", "instagram"] }}
        slots={CAMPAIGN_SLOTS.slice(0, 3)}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /generate all \(3\)/i }));
    await waitFor(() => expect(screen.getByText("3 of 3 posts ready")).toBeInTheDocument());

    expect(writes.maxInFlight()).toBe(3);
    expect(vi.mocked(generateContent).mock.calls.map((call) => call[2]?.campaign)).toEqual([undefined, undefined, undefined]);
    expect(screen.queryByText(/^Job:/)).not.toBeInTheDocument();
  });

  it("gives the posts between the announcement and the day a reuse photo, and writes each from its own picture (B6)", async () => {
    mockNumberedWrites();
    const library = [
      storyReadyAsset("artwork", { tags: ["event-artwork"] }),
      storyReadyAsset("bar", { tags: ["reuse", "bar", "pints"] }),
      storyReadyAsset("crowd", { tags: ["reuse", "music bingo crowd"] }),
      storyReadyAsset("burger", { tags: ["reuse", "burger"] }),
      storyReadyAsset("untagged", { tags: ["pub", "interior"] }),
    ];
    let latest: SlotGeneratedCopy[] = [];
    render(
      <CampaignHarness
        brief={CAMPAIGN_BRIEF}
        slots={CAMPAIGN_SLOTS}
        libraryItems={library}
        selectedMediaIds={["artwork"]}
        onCopies={(copies) => {
          latest = copies;
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /generate all \(5\)/i }));
    await waitFor(() => expect(screen.getAllByText(/^Job:/)).toHaveLength(5));

    // Send order: announce, how it works, meet the host (Jo: no photo of Jo), last call, tonight.
    const byKey = new Map(latest.map((copy) => [copy.slotKey, copy.mediaIds] as const));
    expect(["launch", "week", "host", "last", "day"].map((key) => byKey.get(key))).toEqual([
      undefined,
      ["bar"],
      ["crowd"],
      undefined,
      undefined,
    ]);
    expect(vi.mocked(generateContent).mock.calls.map((call) => call[2]?.mediaIds)).toEqual([
      ["artwork"],
      ["bar"],
      ["crowd"],
      ["artwork"],
      ["artwork"],
    ]);
  });

  it("never replaces a picture the owner chose for a post", async () => {
    mockNumberedWrites();
    const library = [storyReadyAsset("bar", { tags: ["reuse", "bar"] })];
    let latest: SlotGeneratedCopy[] = [];
    render(
      <CampaignHarness
        brief={CAMPAIGN_BRIEF}
        slots={CAMPAIGN_SLOTS.slice(0, 2).concat(CAMPAIGN_SLOTS[4])}
        libraryItems={library}
        initialCopies={[{ slotKey: "week", scheduledAt: slotIso("2026-11-06", "07:00"), status: "pending", copy: null, warnings: [], mediaIds: [] }]}
        onCopies={(copies) => {
          latest = copies;
        }}
      />,
    );

    // A slot already has a (pending) copy, so the button is Regenerate All.
    fireEvent.click(screen.getByRole("button", { name: /regenerate all/i }));
    await waitFor(() => expect(screen.getAllByText(/^Job:/)).toHaveLength(3));

    expect(latest.find((copy) => copy.slotKey === "week")?.mediaIds).toEqual([]);
  });
});

describe("<GenerateStep /> with a platform that has no copy", () => {
  const written = { body: "Written" };

  it.each([
    ["LinkedIn ticked after the copy was written", "linkedin", { body: "FB body" }, undefined, "LinkedIn"],
    ["a LinkedIn caption that was emptied", "linkedin", { body: "FB body" }, { ...written, publishBodyOverride: "" }, "LinkedIn"],
    ["LinkedIn that has its copy", "linkedin", { body: "FB body" }, written, null],
    ["Facebook ticked after a LinkedIn only generation", "linkedin", { body: "" }, written, "Facebook"],
  ])("handles %s", (_label, second, facebook, linkedin, missing) => {
    render(
      <ToastProvider>
        <GenerateStep
          contentId="draft-1"
          contentBrief={{ contentType: "instant_post", platforms: ["facebook", second] } as unknown as ContentBrief}
          selectedSlots={[{ key: "slot-1", date: "2099-06-01", time: "17:00", source: "manual" }]}
          generatedSlotCopies={[
            {
              slotKey: "slot-1",
              scheduledAt: "2099-06-01T16:00:00.000Z",
              status: "ready",
              approved: true,
              copy: {
                facebook,
                instagram: { body: second === "instagram" ? "IG body" : "" },
                ...(linkedin ? { linkedin } : {}),
              },
            },
          ]}
          onSlotCopiesChange={vi.fn()}
          selectedMediaIds={["media-1"]}
          publishMode="schedule"
          isContextStale={false}
          onGeneratedWithContext={vi.fn()}
          onSaveDraft={vi.fn()}
          onScheduleAll={vi.fn()}
          onQueueAll={vi.fn()}
          isSubmitting={false}
          accountId="acc-1"
          libraryItems={[]}
          bannerDefaults={null}
        />
      </ToastProvider>,
    );

    const button = screen.getByRole("button", { name: /Schedule approved/ });
    expect((button as HTMLButtonElement).disabled).toBe(missing !== null);
    const alerts = screen.queryAllByRole("alert").map((alert) => alert.textContent).join(" ");
    if (missing) expect(alerts).toContain(`No ${missing} copy yet`);
    else expect(alerts).toBe("");
  });
});

describe("<GenerateStep /> rules on the card", () => {
  function renderCard({
    platforms = ["facebook", "instagram"],
    facebook = "Quiz on Monday.",
    mediaIds = ["media-1"],
    date = "2099-06-01",
    library = [mediaAsset("media-1"), mediaAsset("media-2")],
    approved = true,
  } = {}): void {
    render(
      <ToastProvider>
        <GenerateStep
          contentId="draft-1"
          contentBrief={{ contentType: "instant_post", platforms } as unknown as ContentBrief}
          selectedSlots={[{ key: "slot-1", date, time: "17:00", source: "manual" }]}
          generatedSlotCopies={[
            {
              slotKey: "slot-1",
              scheduledAt: `${date}T16:00:00.000Z`,
              status: "ready",
              approved,
              copy: { facebook: { body: facebook }, instagram: { body: "Quiz on Monday." } },
            },
          ]}
          onSlotCopiesChange={vi.fn()}
          selectedMediaIds={mediaIds}
          publishMode="schedule"
          isContextStale={false}
          onGeneratedWithContext={vi.fn()}
          onSaveDraft={vi.fn()}
          onScheduleAll={vi.fn()}
          onQueueAll={vi.fn()}
          isSubmitting={false}
          accountId="acc-1"
          libraryItems={library}
          bannerDefaults={null}
        />
      </ToastProvider>,
    );
  }

  it.each([
    ["an Instagram post with no picture", { mediaIds: [] }, "Attach at least one media asset before scheduling."],
    ["two pictures", { mediaIds: ["media-1", "media-2"] }, "Facebook and Instagram posts carry one image."],
    ["a video", { library: [mediaAsset("media-1", { mediaType: "video" })] }, "can only carry images, not video."],
    ["an empty caption", { facebook: "" }, "Add post copy before scheduling."],
    ["a time that has passed", { date: "2026-05-01" }, "That time has passed. Choose a new time."],
  ])("says what is wrong with %s and will not schedule it", (_label, options, message) => {
    renderCard(options);

    expect(screen.getAllByRole("alert").map((alert) => alert.textContent).join(" ")).toContain(message);
    expect(screen.getByRole("button", { name: /Schedule approved/ })).toBeDisabled();
  });

  it("says LinkedIn is not available on a story reopened with it ticked", () => {
    render(
      <ToastProvider>
        <GenerateStep
          contentId="draft-1"
          contentBrief={{ contentType: "story", platforms: ["facebook", "linkedin"] } as unknown as ContentBrief}
          selectedSlots={[{ key: "slot-1", date: "2099-06-01", time: "17:00", source: "manual" }]}
          generatedSlotCopies={[
            {
              slotKey: "slot-1",
              scheduledAt: "2099-06-01T16:00:00.000Z",
              status: "ready",
              approved: true,
              copy: { facebook: { body: "" }, instagram: { body: "" } },
            },
          ]}
          onSlotCopiesChange={vi.fn()}
          selectedMediaIds={["media-1"]}
          publishMode="schedule"
          isContextStale={false}
          onGeneratedWithContext={vi.fn()}
          onSaveDraft={vi.fn()}
          onScheduleAll={vi.fn()}
          onQueueAll={vi.fn()}
          isSubmitting={false}
          accountId="acc-1"
          libraryItems={[]}
          bannerDefaults={null}
        />
      </ToastProvider>,
    );

    expect(screen.getByText(/is not available for stories/)).toHaveTextContent("LinkedIn is not available for stories.");
  });

  it("schedules a post with one picture, words and a time to come", () => {
    renderCard();

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: /Schedule approved/ })).toBeEnabled();
  });
});

describe("<GenerateStep /> with a pin", () => {
  const image = {
    id: "image-1",
    mediaType: "image",
    fileName: "menu.jpg",
    previewUrl: "https://example.test/menu.jpg",
    tags: [],
  } as unknown as MediaAssetSummary;

  function renderPin({ mediaIds = ["image-1"], pin = {}, onChange = vi.fn() } = {}): typeof onChange {
    render(
      <ToastProvider>
        <GenerateStep
          contentId="draft-1"
          contentBrief={{ contentType: "instant_post", platforms: ["pinterest"] } as unknown as ContentBrief}
          selectedSlots={[{ key: "slot-1", date: "2099-06-01", time: "17:00", source: "manual" }]}
          generatedSlotCopies={[
            {
              slotKey: "slot-1",
              scheduledAt: "2099-06-01T16:00:00.000Z",
              status: "ready",
              approved: true,
              copy: {
                facebook: { body: "" },
                instagram: { body: "" },
                pinterest: { body: "Our autumn menu.", title: "Autumn menu", ...pin },
              },
            },
          ]}
          onSlotCopiesChange={onChange}
          selectedMediaIds={mediaIds}
          publishMode="schedule"
          isContextStale={false}
          onGeneratedWithContext={vi.fn()}
          onSaveDraft={vi.fn()}
          onScheduleAll={vi.fn()}
          onQueueAll={vi.fn()}
          isSubmitting={false}
          accountId="acc-1"
          libraryItems={[image]}
          bannerDefaults={null}
        />
      </ToastProvider>,
    );
    return onChange;
  }

  const scheduleButton = (): HTMLButtonElement => screen.getByRole("button", { name: /Schedule approved/ }) as HTMLButtonElement;

  it("can be scheduled with one image and the defaults", async () => {
    renderPin();
    // Open the post's card, where the pin's fields are.
    const header = screen.getAllByRole("button").find((button) => button.textContent?.includes("Jun"));
    fireEvent.click(header!);

    await waitFor(() => expect(screen.getByRole("option", { name: "Menus" })).toBeDefined());
    expect((screen.getByLabelText("Destination link (https)") as HTMLInputElement).value).toBe("https://example.test");
    expect(scheduleButton().disabled).toBe(false);
  });

  it.each([
    ["no image", { mediaIds: [] }, "A pin needs an image"],
    ["a title over the limit", { pin: { title: "x".repeat(101) } }, "title"],
    ["a link that is not https", { pin: { link: "http://example.test" } }, "https"],
  ])("blocks scheduling with %s", (_label, options, words) => {
    renderPin(options);

    expect(scheduleButton().disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain(words);
  });

});
