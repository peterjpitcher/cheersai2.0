/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { ProviderCard } from "./provider-card";

const card = (props: Partial<Parameters<typeof ProviderCard>[0]> = {}) =>
  render(
    <ProviderCard title="LinkedIn" state="not_connected" who={null} lastPosted={{}} canManage {...props}>
      {false}
      {null}
    </ProviderCard>,
  );

describe("ProviderCard", () => {
  afterEach(cleanup);

  it.each(["not_connected", "reconnect_needed"] as const)("says only that it is not available yet when %s and not set up", (state) => {
    card({ state, available: false });

    expect(screen.getByText("Not available yet.")).toBeDefined();
    expect(screen.queryByText(/Connect to start|Reconnect so/)).toBeNull();
  });

  it("leaves no space for buttons when there are none", () => {
    const { container } = card();

    expect(container.querySelector(".mt-6")).toBeNull();
  });

  it("shows a readable London time, without seconds", () => {
    card({ state: "connected", lastPosted: { lastPublishedAt: "2026-07-03T08:57:13.000Z" } });

    expect(screen.getByText(/^Fri 3 Jul( 2026)?, 09:57$/)).toBeDefined();
  });
});
