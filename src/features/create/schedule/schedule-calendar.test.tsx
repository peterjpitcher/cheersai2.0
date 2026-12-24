// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DateTime } from "luxon";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getMinimumScheduleSlot,
  ScheduleCalendar,
} from "@/features/create/schedule/schedule-calendar";

describe("ScheduleCalendar", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("rounds the 10-minute minimum to the next schedulable minute", () => {
    const now = DateTime.fromISO("2026-05-21T20:18:19", { zone: "Europe/London" });

    expect(getMinimumScheduleSlot(now).toFormat("HH:mm")).toBe("20:29");
  });

  it("offers a dynamic 10-minute slot when fixed presets are not enough", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-21T19:18:19Z"));

    const onAddSlot = vi.fn();

    render(
      <ScheduleCalendar
        timezone="Europe/London"
        initialMonth="2026-05"
        selected={[]}
        onAddSlot={onAddSlot}
        onRemoveSlot={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByLabelText("Add custom slot for 21 May"));
    fireEvent.click(screen.getByRole("button", { name: "In 10 min · 20:29" }));

    expect(onAddSlot).toHaveBeenCalledWith({ date: "2026-05-21", time: "20:29" });
  });

  it("starts the current month at the current week in the create flow", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-24T10:00:00.000Z"));

    render(
      <ScheduleCalendar
        timezone="Europe/London"
        initialMonth="2026-05"
        selected={[]}
        onAddSlot={vi.fn()}
        onRemoveSlot={vi.fn()}
      />,
    );

    // The week's earlier days are shown, but nothing can be added to one that has gone.
    expect(screen.getByText("18 May")).toBeInTheDocument();
    expect(screen.queryByText("4 May")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Add custom slot for 18 May")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Add custom slot for 24 May")).toBeInTheDocument();
  });
});
