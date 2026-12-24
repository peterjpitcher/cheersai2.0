// @vitest-environment jsdom
/* eslint-disable @next/next/no-img-element */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AuthProvider } from "@/components/providers/auth-provider";
import { AttentionNeededBanner } from "@/features/planner/attention-needed-banner";
import { PlannerCalendar } from "@/features/planner/planner-calendar-v2";
import { PlannerShell } from "@/features/planner/planner-shell";
import type { AppUser } from "@/lib/auth/types";
import type { ContentItem } from "@/types/content";

const navigation = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  params: new URLSearchParams(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: navigation.push, replace: navigation.replace, refresh: navigation.refresh }),
  useSearchParams: () => navigation.params,
}));
vi.mock("next/image", () => ({ default: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} /> }));
vi.mock("@/features/planner/post-drawer", () => ({ PostDrawer: () => null }));
vi.mock("@/features/planner/google-post-drawer", () => ({ GooglePostDrawer: () => null }));
vi.mock("@/features/planner/activity-feed", () => ({ PlannerActivityFeed: () => null }));
vi.mock("@/components/layout/status-drawer", () => ({ StatusDrawer: () => null }));
vi.mock("@/hooks/use-realtime-feed", () => ({ useNotificationRefresh: vi.fn() }));

function post(overrides: Partial<ContentItem> = {}): ContentItem {
  return {
    id: "post-1",
    accountId: "acc-1",
    contentType: "event",
    status: "scheduled",
    title: null,
    bodyDraft: null,
    campaignName: "Quiz Night",
    preview: null,
    scheduledAt: new Date("2026-12-28T18:30:00.000Z"),
    eventDate: null,
    eventEndDate: null,
    couponCode: null,
    recurringDayOfWeek: null,
    autoConfirm: false,
    aiGenerationParams: null,
    thumbnailUrl: "https://example.com/quiz.jpg",
    placement: "feed",
    platform: "facebook",
    createdAt: new Date("2026-12-01T12:00:00.000Z"),
    updatedAt: new Date("2026-12-01T12:00:00.000Z"),
    ...overrides,
  };
}

function shell(props: Partial<React.ComponentProps<typeof PlannerShell>> = {}) {
  return render(
    <PlannerShell
      items={[post(), post({ id: "post-2", status: "draft", campaignName: "Live music" })]}
      initialView="cal"
      initialShowImages
      dayLine="Thursday 24 December"
      displayMonth="December"
      scheduledCount={1}
      needAttentionCount={0}
      accountId="acc-1"
      initialEvents={[]}
      {...props}
    />,
  );
}

const replaceState = vi.spyOn(window.history, "replaceState");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-24T10:00:00.000Z"));
  navigation.params = new URLSearchParams();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function expectNoServerRead() {
  expect(navigation.push).not.toHaveBeenCalled();
  expect(navigation.replace).not.toHaveBeenCalled();
  expect(navigation.refresh).not.toHaveBeenCalled();
}

describe("changing how the planner looks", () => {
  it("switches between calendar and agenda without asking the server", () => {
    shell();

    fireEvent.click(screen.getByRole("button", { name: "Agenda" }));

    expect(screen.getByRole("button", { name: "Agenda" })).toBeInTheDocument();
    expect(screen.queryByTestId("planner-phone-list")).toBeNull();
    expectNoServerRead();
    expect(replaceState).toHaveBeenCalledWith(null, "", "/planner?view=list");
  });

  it("hides the pictures without asking the server", () => {
    shell();

    fireEvent.click(screen.getByRole("button", { name: "Images" }));

    expectNoServerRead();
    expect(replaceState).toHaveBeenCalledWith(null, "", "/planner?show_images=false");
  });

  it("keeps month buttons and filters in the agenda, and the choice across views", () => {
    shell();
    fireEvent.click(screen.getByRole("button", { name: "Draft" }));

    fireEvent.click(screen.getByRole("button", { name: "Agenda" }));

    expect(screen.getByRole("button", { name: "Previous month, November 2026" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next month, January 2027" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Draft" }).className).toContain("text-[var(--c-orange)]");
    expect(screen.getAllByTestId("post-row")).toHaveLength(1);
    expect(screen.getByTestId("post-row")).toHaveTextContent("Live music");
  });

  it("drops a status from the address when its filter is cleared", () => {
    navigation.params = new URLSearchParams("status=draft");
    shell({ initialStatus: "draft" });

    fireEvent.click(screen.getByRole("button", { name: "Draft" }));

    expect(replaceState).toHaveBeenLastCalledWith(null, "", "/planner");
  });
});

describe("the month shown by default", () => {
  it("is the whole of the current month, with today marked", () => {
    render(<PlannerCalendar items={[]} showImages />);

    // Five full weeks from Monday 30 November, though a post can only be started from today on.
    const grid = document.querySelector('[aria-current="date"]')?.parentElement;
    expect(grid?.children.length).toBeGreaterThanOrEqual(35);
    expect(screen.queryByLabelText("Create post for 1 December")).toBeNull();
    expect(screen.getByLabelText("Create post for 31 December")).toBeInTheDocument();
    expect(within(screen.getByTestId("planner-phone-list")).getByText("Today")).toBeInTheDocument();
    expect(document.querySelector('[aria-current="date"]')).toHaveTextContent("24");
    // A day of next month is in the grid but faded.
    expect(screen.queryByLabelText("Create post for 5 January")).toBeNull();
  });

  it("says when the month has nothing in it, even if next month has", () => {
    render(<PlannerCalendar items={[post({ scheduledAt: new Date("2027-01-02T12:00:00.000Z") })]} showImages />);

    expect(within(screen.getByTestId("planner-phone-list")).getByText("No posts in December.")).toBeInTheDocument();
  });

  it("shows each status on a tile with its picture", () => {
    render(<PlannerCalendar items={[post({ status: "draft" })]} showImages />);

    expect(screen.getAllByText("Draft").length).toBeGreaterThan(2);
  });

  it("shows a held post as held", () => {
    render(<PlannerCalendar items={[{ ...post(), sendHold: "held" } as ContentItem]} showImages={false} />);

    expect(screen.getAllByText("Held").length).toBeGreaterThan(0);
  });
});

describe("the brand's time zone", () => {
  it("is used for the time and the day on a tile", () => {
    render(
      <AuthProvider value={{ timezone: "America/New_York", features: {} } as unknown as AppUser}>
        <PlannerCalendar items={[post({ scheduledAt: new Date("2026-12-28T02:30:00.000Z") })]} showImages={false} />
      </AuthProvider>,
    );

    expect(screen.getAllByText("21:30").length).toBeGreaterThan(0);
    expect(within(screen.getByTestId("planner-phone-list")).getByText("Sunday 27 December")).toBeInTheDocument();
  });
});

describe("failed posts banner", () => {
  it("has touch sized buttons", () => {
    render(<AttentionNeededBanner accountId="acc-1" initialCount={2} />);

    expect(screen.getByRole("link", { name: "View failed posts" }).className).toContain("max-md:min-h-11");
    expect(screen.getByRole("button", { name: "Dismiss banner" }).className).toContain("size-11");
  });
});

describe("while another month is loading", () => {
  const nextMonth = () => fireEvent.click(screen.getByRole("button", { name: /^Next month/ }));

  it("holds Agenda and Images, so the month change goes through", () => {
    shell({ month: "2026-12", today: "2026-12-24" });
    nextMonth();

    fireEvent.click(screen.getByRole("button", { name: "Agenda" }));
    fireEvent.click(screen.getByRole("button", { name: "Images" }));

    expect(navigation.push).toHaveBeenCalledWith("/planner?month=2027-01", { scroll: false });
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("keeps the month asked for in any address it writes", () => {
    navigation.params = new URLSearchParams("status=draft");
    shell({ month: "2026-12", today: "2026-12-24", initialStatus: "draft" });
    nextMonth();

    fireEvent.click(screen.getByRole("button", { name: "Draft" }));

    // Asked of the router, because writing the address in place would drop the month change.
    expect(navigation.replace).toHaveBeenLastCalledWith("/planner?month=2027-01", { scroll: false });
    expect(replaceState).not.toHaveBeenCalled();
  });

  it.each(["cal", "list"] as const)("does not say there are no posts (%s)", (initialView) => {
    shell({ month: "2026-12", today: "2026-12-24", initialView });
    nextMonth();

    expect(screen.getByRole("status")).toHaveTextContent("Loading posts");
    expect(screen.queryByText(/No posts in/)).toBeNull();
    expect(screen.queryByText("Nothing planned today.")).toBeNull();
  });

  it.each(["cal", "list"] as const)("does not say there are no posts when they could not be read (%s)", (initialView) => {
    shell({ month: "2026-12", today: "2026-12-24", initialView, items: [], loadFailed: true });

    expect(screen.queryByText(/No posts in/)).toBeNull();
    expect(screen.queryByText("Nothing planned today.")).toBeNull();
  });
});

describe("a tab left open over the end of a month", () => {
  it.each(["cal", "list"] as const)("still shows the month the server read (%s)", (initialView) => {
    vi.setSystemTime(new Date("2027-01-02T10:00:00.000Z"));

    shell({ month: "2026-12", today: "2026-12-24", initialView, items: [post({ scheduledAt: new Date("2026-12-24T12:00:00.000Z") })] });

    expect(screen.getByText("December 2026")).toBeInTheDocument();
    // The button, and the mark on the day itself.
    expect(screen.getAllByText("Today").length).toBeGreaterThan(1);
  });
});
