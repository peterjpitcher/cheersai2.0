// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useUnsavedGuard } from "@/features/planner/use-unsaved-guard";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

/** Stands for the router's own listener, which would act on a Back press. */
const router = vi.fn();
let back: ReturnType<typeof vi.spyOn>;
let pushState: ReturnType<typeof vi.spyOn>;

const pressBack = () => window.dispatchEvent(new PopStateEvent("popstate"));

beforeEach(() => {
  back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  pushState = vi.spyOn(window.history, "pushState");
  window.addEventListener("popstate", router);
});

afterEach(() => {
  cleanup();
  // Lets any step back the guard asked for arrive.
  pressBack();
  window.removeEventListener("popstate", router);
  vi.restoreAllMocks();
  router.mockReset();
});

function guard(answer: boolean) {
  const confirm = vi.fn().mockResolvedValue(answer);
  const hook = renderHook(({ dirty }) => useUnsavedGuard(dirty, confirm), { initialProps: { dirty: true } });
  return { confirm, ...hook };
}

describe("pressing Back over unsaved text", () => {
  it("asks first, and stays put when the answer is no", async () => {
    const { confirm } = guard(false);

    pressBack();

    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Leave without saving?" }));
    expect(router).not.toHaveBeenCalled();
    await waitFor(() => expect(pushState).toHaveBeenCalledTimes(2));
    expect(back).not.toHaveBeenCalled();
  });

  it("goes back when the answer is yes, without a second press", async () => {
    guard(true);

    pressBack();
    await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
    pressBack();

    expect(router).toHaveBeenCalledTimes(1);
  });

  it("leaves no extra step behind once the text is saved", () => {
    const { rerender, confirm } = guard(false);

    rerender({ dirty: false });
    pressBack();

    expect(back).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    expect(router).not.toHaveBeenCalled();
  });

  it("does nothing to history when nothing was typed", () => {
    renderHook(() => useUnsavedGuard(false, vi.fn()));

    pressBack();

    expect(pushState).not.toHaveBeenCalled();
    expect(router).toHaveBeenCalledTimes(1);
  });
});
