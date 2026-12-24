// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const changePassword = vi.fn();
vi.mock("@/lib/auth/actions", () => ({
  changePassword: (...args: unknown[]) => changePassword(...args),
}));

import { SignInRedirect, signInPathFor } from "@/components/auth/sign-in-redirect";
import { PasswordForm } from "@/features/settings/password-form";

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("a signed-out visitor following a link", () => {
  it("is sent to sign in with the page they asked for, including the anchor", () => {
    const replace = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { pathname: "/admin", search: "?tab=1", hash: "#offboarding", replace },
    });

    render(<SignInRedirect />);

    expect(replace).toHaveBeenCalledWith("/login?next=%2Fadmin%3Ftab%3D1%23offboarding");
    expect(signInPathFor("/planner/abc")).toBe("/login?next=%2Fplanner%2Fabc");
    Object.defineProperty(window, "location", { configurable: true, value: original });
  });
});

describe("changing your password", () => {
  it("shows why when it is refused", async () => {
    changePassword.mockResolvedValue({ error: "Your current password is not right." });
    render(<PasswordForm />);

    fireEvent.submit(screen.getByRole("button", { name: "Change password" }).closest("form") as HTMLFormElement);

    expect((await screen.findByRole("alert")).textContent).toBe("Your current password is not right.");
  });
});
