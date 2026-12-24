// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const params = vi.hoisted(() => ({ current: new URLSearchParams() }));
vi.mock("next/navigation", () => ({ useSearchParams: () => params.current }));
const sendMagicLink = vi.fn();
vi.mock("@/lib/auth/actions", () => ({
  sendMagicLink: (...args: unknown[]) => sendMagicLink(...args),
  signInWithPassword: vi.fn(),
}));

import { LoginForm } from "./login-form";

beforeEach(() => {
  vi.clearAllMocks();
  params.current = new URLSearchParams();
});
afterEach(cleanup);

describe("an expired email link", () => {
  it.each([
    ["signup", "That sign-up link has expired", "/signup"],
    ["invite", "That invitation link has expired", "/forgot-password"],
    ["recovery", "That link has expired", "/forgot-password"],
  ])("answers a %s link with its own way forward", (type, words, href) => {
    params.current = new URLSearchParams(`error=confirmation_failed&type=${type}`);

    render(<LoginForm aside={null} noAccount={null} />);

    const message = screen.getByText(words, { exact: false });
    expect(message.querySelector("a")?.getAttribute("href")).toBe(href);
  });
});

describe("the magic link screen", () => {
  it("does not claim an email was sent, and offers the form again", async () => {
    sendMagicLink.mockResolvedValue({ success: true });
    render(<LoginForm aside={null} noAccount={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Use magic link instead" }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "a@b.test" } });
    fireEvent.click(screen.getByRole("button", { name: /Send magic link/ }));

    expect(await screen.findByText(/If that address has a Cheers account/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use a different email" }));

    await waitFor(() => expect(screen.getByLabelText("Email")).toBeTruthy());
  });
});
