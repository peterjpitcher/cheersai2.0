// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { PlannerMediaSwapButton } from "@/features/planner/planner-media-swap-button";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/planner/actions", () => ({ loadPlannerMediaLibrary: vi.fn().mockResolvedValue([]) }));
vi.mock("@/features/planner/content-media-editor", () => ({
  PlannerContentMediaEditor: () => <button type="button">Pick a picture</button>,
}));

afterEach(cleanup);

describe("media editor opened from inside a drawer", () => {
  it("can be clicked, and clicking in it does not close the drawer", async () => {
    const onOpenChange = vi.fn();
    render(
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent>
          <SheetTitle>Post</SheetTitle>
          <SheetDescription>Post</SheetDescription>
          <PlannerMediaSwapButton contentId="c-1" initialMedia={[]} placement="feed" />
        </SheetContent>
      </Sheet>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const inside = await screen.findByText("Pick a picture");
    // Let the drawer's outside-click listener attach.
    await new Promise((resolve) => setTimeout(resolve, 10));

    // A modal drawer switches pointer events off for everything outside it.
    let node: HTMLElement | null = inside;
    let pointerEvents = "";
    while (node && !pointerEvents) {
      pointerEvents = node.style.pointerEvents;
      node = node.parentElement;
    }
    expect(pointerEvents).toBe("auto");

    fireEvent.pointerDown(inside);
    fireEvent.click(inside);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByText("Pick a picture")).toBeInTheDocument();
  });
});
