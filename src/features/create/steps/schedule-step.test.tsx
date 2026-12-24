// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ExistingPlannerItemDisplay } from "@/features/create/schedule/schedule-calendar";
import { ScheduleStep } from "@/features/create/steps/schedule-step";
import type { ContentBrief } from "@/features/create/schemas/content-schemas";
import type { ScheduleSlot } from "@/types/content";

const getCalendarItemsActionMock = vi.hoisted(() => vi.fn());

vi.mock("@/app/actions/content", () => ({
  getCalendarItemsAction: getCalendarItemsActionMock,
}));

beforeEach(() => {
  // An empty planner unless a test says otherwise: how every new venue starts.
  getCalendarItemsActionMock.mockResolvedValue({ data: [] });
});

const storyBrief: ContentBrief = {
  contentType: "story",
  title: "Weekend story",
  prompt: "",
  platforms: ["facebook", "instagram"],
  tone: "friendly_warm",
  lengthPreference: "standard",
  includeHashtags: true,
  includeEmojis: true,
  ctaStyle: "default",
  proofPoints: [],
};

function StoryScheduleHarness() {
  const [slots, setSlots] = useState<ScheduleSlot[]>([]);

  return (
    <ScheduleStep
      contentId="draft-1"
      contentBrief={storyBrief}
      publishMode="schedule"
      selectedSlots={slots}
      onPublishModeChange={vi.fn()}
      onSlotsChange={setSlots}
      accountId="acc-1"
    />
  );
}

describe("<ScheduleStep />", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("keeps earlier story slots when another story slot is added", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-01T08:00:00.000Z"));

    render(<StoryScheduleHarness />);

    fireEvent.click(screen.getByLabelText("Add custom slot for 5 May"));
    fireEvent.click(screen.getByRole("button", { name: "7am" }));

    expect(screen.getByText("1 slot selected.")).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Add custom slot for 6 May"));
    fireEvent.click(screen.getByRole("button", { name: "7am" }));

    expect(screen.getByText("2 slots selected.")).toBeInTheDocument();
    expect(screen.getAllByText("07:00")).toHaveLength(2);
  });

  it("opens the schedule calendar on the current month, not the event month", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-24T10:00:00.000Z"));

    render(
      <ScheduleStep
        contentId="draft-1"
        contentBrief={{
          contentType: "event",
          title: "Future event",
          prompt: "",
          platforms: ["facebook", "instagram"],
          tone: "friendly_warm",
          lengthPreference: "standard",
          includeHashtags: true,
          includeEmojis: true,
          ctaStyle: "default",
          proofPoints: [],
          eventName: "Future event",
          eventDate: "2026-06-15",
          eventTime: "19:00",
          placements: ["feed"],
        } as ContentBrief}
        publishMode="schedule"
        selectedSlots={[]}
        onPublishModeChange={vi.fn()}
        onSlotsChange={vi.fn()}
        accountId="acc-1"
      />,
    );

    expect(screen.getByText("May 2026")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Event timing: 7am on the day, 11:00 on the days before (PR #31)
// ---------------------------------------------------------------------------

function eventBrief(eventDate: string, eventTime: string): ContentBrief {
  return {
    contentType: "event",
    title: "Live music",
    prompt: "",
    platforms: ["facebook", "instagram"],
    tone: "friendly_warm",
    lengthPreference: "standard",
    includeHashtags: true,
    includeEmojis: true,
    ctaStyle: "default",
    proofPoints: [],
    eventName: "Live music",
    eventDate,
    eventTime,
    placements: ["feed", "story"],
  } as ContentBrief;
}

function offerBrief(endDate: string, startDate?: string): ContentBrief {
  return {
    ...(startDate === undefined ? {} : { startDate }),
    contentType: "promotion",
    title: "Two for one",
    prompt: "",
    platforms: ["facebook", "instagram"],
    tone: "friendly_warm",
    lengthPreference: "standard",
    includeHashtags: true,
    includeEmojis: true,
    ctaStyle: "default",
    proofPoints: [],
    offerSummary: "Two mains for the price of one",
    endDate,
    placements: ["feed", "story"],
  } as ContentBrief;
}

function existingPost(id: string, scheduledFor: string): ExistingPlannerItemDisplay {
  return {
    id,
    scheduledFor,
    platform: "facebook",
    status: "scheduled",
    placement: "feed",
    campaignName: "Quiz night",
  };
}

function EventScheduleHarness({
  brief,
  onSlotsChange,
}: {
  brief: ContentBrief;
  onSlotsChange: (slots: ScheduleSlot[]) => void;
}) {
  const [slots, setSlots] = useState<ScheduleSlot[]>([]);

  return (
    <ScheduleStep
      contentId="draft-1"
      contentBrief={brief}
      publishMode="schedule"
      selectedSlots={slots}
      onPublishModeChange={vi.fn()}
      onSlotsChange={(next) => {
        setSlots(next);
        onSlotsChange(next);
      }}
      accountId="acc-1"
    />
  );
}

/** The suggestion buttons in calendar order, as "<label> · <time>". */
function suggestedSlots(): string[] {
  return screen
    .getAllByRole("button", { name: /^Add suggested slot · / })
    .map((button) => (button.textContent ?? "").replace("Add suggested slot · ", ""));
}

async function plannerLoaded(): Promise<void> {
  await waitFor(() => expect(getCalendarItemsActionMock).toHaveBeenCalled());
  await waitFor(() => expect(screen.queryByText("Loading existing schedule...")).not.toBeInTheDocument());
}

describe("<ScheduleStep /> event timing", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("suggests the event-day post at 07:00 on an empty planner, on the day the clocks go back", async () => {
    // Monday 12 October 2026, 09:00 BST. The event is on Sunday 25 October,
    // when the clocks go back from BST to GMT at 02:00. Only Date is faked so
    // the planner fetch and waitFor still run on real timers.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-12T08:00:00.000Z"));
    const onSlotsChange = vi.fn();

    render(<EventScheduleHarness brief={eventBrief("2026-10-25", "20:00")} onSlotsChange={onSlotsChange} />);
    await plannerLoaded();

    expect(suggestedSlots()).toEqual([
      "Weekly hype · 1 week out · 11:00",
      "2 days to go · 11:00",
      "1 day to go · 11:00",
      "Event day · 07:00",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Add suggested slot · Event day · 07:00" }));

    expect(onSlotsChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ date: "2026-10-25", time: "07:00", label: "Event day", source: "suggestion" }),
    ]);
  });

  it("suggests nothing before the event ahead of it has finished, and says when posts can start", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-12T08:00:00.000Z"));
    const brief = {
      ...eventBrief("2026-10-25", "20:00"),
      promotionWindow: { opensOn: "2026-10-24", afterEvent: "Spooky Quiz", afterDate: "2026-10-23", category: "Quiz Night" },
    } as ContentBrief;

    render(<EventScheduleHarness brief={brief} onSlotsChange={vi.fn()} />);
    await plannerLoaded();

    expect(suggestedSlots()).toEqual(["1 day to go · 11:00", "Event day · 07:00"]);
    expect(
      screen.getByText(/can start on Saturday 24th October, after Spooky Quiz on Friday 23rd October\./),
    ).toBeInTheDocument();
  });

  it("keeps the event-day post at 07:00 and the usual deconfliction when the month already has posts", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-12T08:00:00.000Z"));
    getCalendarItemsActionMock.mockResolvedValue({
      data: [
        // Saturday 24 October, 12:00 BST: the "1 day to go" day.
        existingPost("existing-1", "2026-10-24T11:00:00.000Z"),
        // Sunday 25 October, 18:30 GMT: the event day itself.
        existingPost("existing-2", "2026-10-25T18:30:00.000Z"),
      ],
    });

    render(<EventScheduleHarness brief={eventBrief("2026-10-25", "20:00")} onSlotsChange={vi.fn()} />);
    await plannerLoaded();
    expect(screen.getAllByText("Quiz night")).toHaveLength(2);

    // "1 day to go" is dropped because its day is taken and its label only fits
    // that day; the event-day post stays on its day, at 07:00, despite the post
    // already there. Nothing else moves.
    expect(suggestedSlots()).toEqual([
      "Weekly hype · 1 week out · 11:00",
      "2 days to go · 11:00",
      "Event day · 07:00",
    ]);
  });

  it("suggests the event-day post at 07:00 for an event in GMT", async () => {
    // Monday 2 November 2026, 09:00 GMT; the event is on Saturday 14 November.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-02T09:00:00.000Z"));
    const onSlotsChange = vi.fn();

    render(<EventScheduleHarness brief={eventBrief("2026-11-14", "19:00")} onSlotsChange={onSlotsChange} />);
    await plannerLoaded();

    expect(suggestedSlots()).toEqual([
      "Weekly hype · 1 week out · 11:00",
      "2 days to go · 11:00",
      "1 day to go · 11:00",
      "Event day · 07:00",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Add suggested slot · Event day · 07:00" }));

    expect(onSlotsChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ date: "2026-11-14", time: "07:00", label: "Event day", source: "suggestion" }),
    ]);
  });

  it("suggests the event-day post at 07:00 while the planner is still loading", () => {
    // A slow planner fetch must not leave an event-day suggestion at the
    // default 11:00 on screen for the owner to click before the existing
    // posts arrive.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-12T08:00:00.000Z"));
    getCalendarItemsActionMock.mockReturnValue(new Promise(() => {}));

    render(<EventScheduleHarness brief={eventBrief("2026-10-25", "20:00")} onSlotsChange={vi.fn()} />);

    expect(screen.getByText("Loading existing schedule...")).toBeInTheDocument();
    expect(suggestedSlots()).toContain("Event day · 07:00");
    expect(suggestedSlots()).not.toContain("Event day · 11:00");
  });
});

// ---------------------------------------------------------------------------
// Offer (promotion) suggestions: each day offered once, planner empty or not
// ---------------------------------------------------------------------------

describe("<ScheduleStep /> offer suggestions", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("offers the same suggestions on an empty planner as on one with an unrelated post", async () => {
    // Monday 12 October 2026, 09:00 BST; the offer ends tomorrow.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-12T08:00:00.000Z"));
    const offer = offerBrief("2026-10-13");

    render(<EventScheduleHarness brief={offer} onSlotsChange={vi.fn()} />);
    await plannerLoaded();
    const onEmptyPlanner = suggestedSlots();
    cleanup();

    getCalendarItemsActionMock.mockResolvedValue({
      // Tuesday 20 October, 12:00 BST: no offer suggestion falls on that day.
      data: [existingPost("existing-1", "2026-10-20T11:00:00.000Z")],
    });
    render(<EventScheduleHarness brief={offer} onSlotsChange={vi.fn()} />);
    await plannerLoaded();
    expect(screen.getByText("Quiz night")).toBeInTheDocument();
    const withUnrelatedPost = suggestedSlots();

    expect(onEmptyPlanner).toEqual(["Launch · 11:00", "Last chance · 11:00"]);
    expect(withUnrelatedPost).toEqual(onEmptyPlanner);
  });

  it("offers each day once when the offer ends on the day the clocks go back", async () => {
    // Saturday 24 October 2026, 09:00 BST; the offer ends on Sunday 25 October.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-24T08:00:00.000Z"));
    const onSlotsChange = vi.fn();

    render(<EventScheduleHarness brief={offerBrief("2026-10-25")} onSlotsChange={onSlotsChange} />);
    await plannerLoaded();

    expect(suggestedSlots()).toEqual(["Launch · 11:00", "Last chance · 11:00"]);

    fireEvent.click(screen.getByRole("button", { name: "Add suggested slot · Launch · 11:00" }));
    fireEvent.click(screen.getByRole("button", { name: "Add suggested slot · Last chance · 11:00" }));

    expect(onSlotsChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ date: "2026-10-24", time: "11:00", label: "Launch", source: "suggestion" }),
      expect.objectContaining({ date: "2026-10-25", time: "11:00", label: "Last chance", source: "suggestion" }),
    ]);
  });

  it("launches an offer that starts next week on its start date, not today", async () => {
    // Monday 12 October 2026, 09:00 BST; the offer runs from Monday 19 October
    // to Thursday 29 October, over the clock change on Sunday 25 October.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-12T08:00:00.000Z"));
    const onSlotsChange = vi.fn();

    render(<EventScheduleHarness brief={offerBrief("2026-10-29", "2026-10-19")} onSlotsChange={onSlotsChange} />);
    await plannerLoaded();

    expect(suggestedSlots()).toEqual(["Launch · 11:00", "Mid-run reminder · 11:00", "Last chance · 11:00"]);

    fireEvent.click(screen.getByRole("button", { name: "Add suggested slot · Launch · 11:00" }));
    fireEvent.click(screen.getByRole("button", { name: "Add suggested slot · Mid-run reminder · 11:00" }));
    fireEvent.click(screen.getByRole("button", { name: "Add suggested slot · Last chance · 11:00" }));

    expect(onSlotsChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ date: "2026-10-19", time: "11:00", label: "Launch", source: "suggestion" }),
      expect.objectContaining({ date: "2026-10-24", time: "11:00", label: "Mid-run reminder", source: "suggestion" }),
      expect.objectContaining({ date: "2026-10-29", time: "11:00", label: "Last chance", source: "suggestion" }),
    ]);
  });

  it("launches today when the offer's start date is blank", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-12T08:00:00.000Z"));
    const onSlotsChange = vi.fn();

    render(<EventScheduleHarness brief={offerBrief("2026-10-13", "")} onSlotsChange={onSlotsChange} />);
    await plannerLoaded();

    fireEvent.click(screen.getByRole("button", { name: "Add suggested slot · Launch · 11:00" }));

    expect(onSlotsChange).toHaveBeenLastCalledWith([
      expect.objectContaining({ date: "2026-10-12", time: "11:00", label: "Launch", source: "suggestion" }),
    ]);
  });

  it("suggests nothing for an offer that has already ended", async () => {
    // Monday 12 October 2026, 09:00 BST; the offer ended yesterday. A draft
    // saved before its end date passed can still reach this step.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-12T08:00:00.000Z"));

    render(<EventScheduleHarness brief={offerBrief("2026-10-11")} onSlotsChange={vi.fn()} />);
    await plannerLoaded();

    expect(screen.queryAllByRole("button", { name: /^Add suggested slot · / })).toEqual([]);
  });

  it("says which suggested days were left out, and flags dates from an earlier event date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-05-24T10:00:00.000Z"));
    getCalendarItemsActionMock.mockResolvedValue({
      data: [{ id: "taken", scheduledFor: "2026-06-08T11:00:00.000Z", platform: "facebook", status: "scheduled" }],
    });

    render(
      <ScheduleStep
        contentId="draft-1"
        contentBrief={{ ...storyBrief, contentType: "event", eventName: "Quiz", eventDate: "2026-06-15", eventTime: "19:00", placements: ["feed"] } as ContentBrief}
        publishMode="schedule"
        selectedSlots={[{ key: "old", date: "2026-05-29", time: "09:00", source: "suggestion", suggestionId: "gone" }]}
        onPublishModeChange={vi.fn()}
        onSlotsChange={vi.fn()}
        accountId="acc-1"
      />,
    );

    expect(await screen.findByText(/Not suggested because something is already posted that day: 8 Jun/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("29 May: suggested from dates you have since changed");
  });
});
