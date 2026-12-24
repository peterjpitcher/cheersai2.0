// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PostRow } from "@/features/planner/post-row";
import { toGoogleTile } from "@/lib/google-posts/tile";

vi.mock("next/image", () => ({ default: () => null }));

afterEach(cleanup);

describe("a Google tile the sender is waiting on", () => {
  it.each([
    ["held", "Held"],
    ["uncertain", "Could not confirm"],
  ])("says a %s post is %s", (state, label) => {
    const tile = toGoogleTile({
      id: "g-1", accountId: "acc-1", state, when: new Date("2027-07-10T07:00:00.000Z"),
      title: "Quiz night", campaignName: null, thumbnailUrl: null,
    });
    render(<PostRow item={tile} onOpen={vi.fn()} />);

    expect(screen.getByText(label)).toBeInTheDocument();
  });
});
