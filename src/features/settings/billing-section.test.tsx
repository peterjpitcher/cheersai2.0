// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/providers/toast-provider";
import { BillingSection, type CheckoutReturn } from "@/features/settings/billing-section";
import type { BillingOverview, BillingPlanOption } from "@/lib/billing/overview";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const mockStartCheckout = vi.fn();
const mockOpenPortal = vi.fn();
const mockCheckAgain = vi.fn();
vi.mock("@/app/(app)/settings/billing-actions", () => ({
  startCheckout: (...a: unknown[]) => mockStartCheckout(...a),
  openBillingPortal: (...a: unknown[]) => mockOpenPortal(...a),
  checkBillingAgain: (...a: unknown[]) => mockCheckAgain(...a),
}));

const BRAND = "2c3d4e5f-6071-4b8c-9dae-1f2a3b4c5d6e";

const PLANS: BillingPlanOption[] = [
  { plan: "starter", name: "Starter", monthlyLabel: "£29.99 + VAT a month", annualLabel: "£323.89 + VAT a year", summary: "120 posts" },
  { plan: "professional", name: "Professional", monthlyLabel: "£59.99 + VAT a month", annualLabel: "£647.89 + VAT a year", summary: "400 posts" },
];

const NEW_BRAND: BillingOverview = {
  state: "incomplete",
  subscription: null,
  hasCustomer: false,
  liveSubscription: false,
  trial: "eligible",
  checkoutReady: true,
  portalReady: true,
  trialLimitsPlan: { plan: "starter", name: "Starter" },
  trialRefusedRepeatCard: false,
};

/** A brand whose Checkout trial was cancelled because the card had a Cheers trial before (spec §4.7). */
const REFUSED_TRIAL: BillingOverview = {
  ...NEW_BRAND,
  state: "lapsed",
  hasCustomer: true,
  trial: "ineligible",
  trialRefusedRepeatCard: true,
  subscription: {
    plan: "starter",
    planName: "Starter",
    interval: "month",
    status: "canceled",
    cancelAtPeriodEnd: false,
    trialEndLabel: "12 October 2026",
    periodEndLabel: "12 October 2026",
    graceEndLabel: null,
  },
};

const REFUSED_MESSAGE =
  "This card has already been used for a Cheers free trial, so this plan cannot start with one. Start your plan today to carry on.";

const assign = vi.fn();

function renderSection(overview: BillingOverview | null, options: { canManage?: boolean; checkoutReturn?: CheckoutReturn } = {}) {
  return render(
    <ToastProvider>
      <BillingSection
        accountId={BRAND}
        overview={overview}
        plans={PLANS}
        canManage={options.canManage ?? true}
        checkoutReturn={options.checkoutReturn ?? null}
        trialDays={14}
      />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, "location", { configurable: true, value: { ...window.location, assign } });
});

afterEach(() => cleanup());

describe("BillingSection", () => {
  it("shows a comped brand 'Included, no billing' and never a payment prompt", () => {
    renderSection({ ...NEW_BRAND, state: "comped" });
    expect(screen.getByText("Included, no billing.")).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryByText(/free trial/i)).not.toBeInTheDocument();
  });

  it("keeps Manage billing for an owner of a comped brand that still has a live Stripe subscription", async () => {
    mockOpenPortal.mockResolvedValue({ success: true, url: "https://billing.stripe.com/p/session/test_1" });
    renderSection({ ...NEW_BRAND, state: "comped", hasCustomer: true, liveSubscription: true });
    expect(screen.getByText("Included, no billing.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("This brand still has a Stripe subscription.");
    fireEvent.click(screen.getByRole("button", { name: "Manage billing" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://billing.stripe.com/p/session/test_1"));
    cleanup();

    // A member of the same brand sees only the plan line.
    renderSection({ ...NEW_BRAND, state: "comped", hasCustomer: true, liveSubscription: true }, { canManage: false });
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("lets an owner of a new brand pick a plan and period, then sends them to Checkout", async () => {
    mockStartCheckout.mockResolvedValue({ success: true, url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    renderSection(NEW_BRAND);

    expect(screen.getByText("£29.99 + VAT a month")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Annual/));
    expect(screen.getByText("£647.89 + VAT a year")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Professional/));
    fireEvent.click(screen.getByRole("button", { name: "Start 14-day free trial" }));

    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay/cs_test_1"));
    expect(mockStartCheckout).toHaveBeenCalledWith({ plan: "professional", interval: "year", accountId: BRAND });
  });

  it("says a Professional trial runs on Starter limits, before and during the trial (spec §2.1)", () => {
    renderSection(NEW_BRAND);
    const note = "Your free trial uses Starter limits; Professional limits start when the trial ends.";
    expect(screen.queryByText(note)).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Professional/));
    expect(screen.getByText(note)).toBeInTheDocument();
    cleanup();

    renderSection({
      ...NEW_BRAND,
      state: "trialing",
      hasCustomer: true,
      trial: "ineligible",
      subscription: {
        plan: "professional",
        planName: "Professional",
        interval: "month",
        status: "trialing",
        cancelAtPeriodEnd: false,
        trialEndLabel: "10 October 2026",
        periodEndLabel: "10 October 2026",
        graceEndLabel: null,
      },
    });
    expect(screen.getByText(note)).toBeInTheDocument();
  });

  it("shows the owner an error when Checkout cannot start", async () => {
    mockStartCheckout.mockResolvedValue({ error: "Could not start checkout. Please try again." });
    renderSection(NEW_BRAND);
    fireEvent.click(screen.getByRole("button", { name: "Start 14-day free trial" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not start checkout");
    expect(assign).not.toHaveBeenCalled();
  });

  it("shows a member the state only", () => {
    renderSection(NEW_BRAND, { canManage: false });
    expect(screen.getByText("Ask an owner of this brand to choose a plan.")).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("says billing is not set up instead of offering a plan when Stripe is not configured", () => {
    renderSection({ ...NEW_BRAND, checkoutReady: false });
    expect(screen.getByText(/Billing is not set up yet/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /free trial/ })).not.toBeInTheDocument();
  });

  it("shows 'Confirming your payment' after Checkout until the subscription is recorded, with Check again", async () => {
    mockCheckAgain.mockResolvedValue({ success: true, state: "trialing" });
    renderSection(NEW_BRAND, { checkoutReturn: "success" });
    expect(screen.getByText(/Confirming your payment/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(mockCheckAgain).toHaveBeenCalledWith({ accountId: BRAND }));
    // The action redraws the page; asking again here would draw it twice.
    expect(refresh).not.toHaveBeenCalled();
  });

  it("shows a returning (lapsed) customer 'Confirming your payment' after Checkout, not 'Your subscription has ended'", async () => {
    mockCheckAgain.mockResolvedValue({ success: true, state: "lapsed" });
    renderSection(
      {
        ...NEW_BRAND,
        state: "lapsed",
        hasCustomer: true,
        trial: "ineligible",
        subscription: {
          plan: "starter",
          planName: "Starter",
          interval: "month",
          status: "canceled",
          cancelAtPeriodEnd: false,
          trialEndLabel: null,
          periodEndLabel: "1 September 2026",
          graceEndLabel: null,
        },
      },
      { checkoutReturn: "success" },
    );

    expect(screen.getByText(/Confirming your payment/)).toBeInTheDocument();
    expect(screen.queryByText(/Your subscription has ended/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Continue to payment/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Not confirmed yet")).toBeInTheDocument();
  });

  it("still tells a lapsed brand its subscription has ended when it has not just been through Checkout", () => {
    renderSection({
      ...NEW_BRAND,
      state: "lapsed",
      hasCustomer: true,
      trial: "ineligible",
      subscription: {
        plan: "starter",
        planName: "Starter",
        interval: "month",
        status: "canceled",
        cancelAtPeriodEnd: false,
        trialEndLabel: null,
        periodEndLabel: null,
        graceEndLabel: null,
      },
    });
    expect(screen.getByText(/Your subscription has ended/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue to payment" })).toBeInTheDocument();
  });

  it("tells an owner whose trial was refused for a repeat card why, and offers a paid plan with no trial (spec §4.7)", async () => {
    mockStartCheckout.mockResolvedValue({ success: true, url: "https://checkout.stripe.com/c/pay/cs_test_paid" });
    renderSection(REFUSED_TRIAL);

    expect(screen.getByRole("status")).toHaveTextContent(REFUSED_MESSAGE);
    expect(screen.queryByText(/Your subscription has ended/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /free trial/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Continue to payment" }));
    await waitFor(() => expect(mockStartCheckout).toHaveBeenCalledWith({ plan: "starter", interval: "month", accountId: BRAND }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay/cs_test_paid"));
  });

  it("shows the refusal on return from Checkout instead of 'Confirming your payment'", () => {
    renderSection(REFUSED_TRIAL, { checkoutReturn: "success" });
    expect(screen.getByRole("status")).toHaveTextContent(REFUSED_MESSAGE);
    expect(screen.queryByText(/Confirming your payment/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue to payment" })).toBeInTheDocument();
  });

  it("shows a member of a refused brand the reason but no plan picker", () => {
    renderSection(REFUSED_TRIAL, { canManage: false });
    expect(screen.getByRole("status")).toHaveTextContent(REFUSED_MESSAGE);
    expect(screen.getByText("Ask an owner of this brand to choose a plan.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue to payment" })).not.toBeInTheDocument();
  });

  it("does not say 'Not confirmed yet' when Check again finds the trial was refused", async () => {
    mockCheckAgain.mockResolvedValue({ success: true, state: "lapsed", trialRefused: true });
    renderSection(NEW_BRAND, { checkoutReturn: "success" });
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(mockCheckAgain).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("Not confirmed yet")).not.toBeInTheDocument();
  });

  it("does not promise a free trial it cannot be sure of", () => {
    renderSection({ ...NEW_BRAND, hasCustomer: true, trial: "uncertain" });
    expect(screen.queryByRole("button", { name: /free trial/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue to checkout" })).toBeInTheDocument();
    expect(screen.getByText(/Includes a 14-day free trial if this is the brand's first Cheers subscription\./)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Professional/));
    expect(screen.getByText(/If a free trial applies, it uses Starter limits/)).toBeInTheDocument();
  });

  it("offers no trial to a brand that has subscribed before", () => {
    renderSection({ ...NEW_BRAND, hasCustomer: true, trial: "ineligible" });
    expect(screen.queryByText(/free trial/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue to payment" })).toBeInTheDocument();
  });

  it("opens the portal for the brand the page was rendered for", async () => {
    mockOpenPortal.mockResolvedValue({ error: "You switched brand in another tab. Refresh the page and try again." });
    renderSection({ ...NEW_BRAND, state: "lapsed", hasCustomer: true, trial: "ineligible" });
    fireEvent.click(screen.getByRole("button", { name: "Manage billing" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("You switched brand in another tab.");
    expect(mockOpenPortal).toHaveBeenCalledWith({ accountId: BRAND });
    expect(assign).not.toHaveBeenCalled();
  });

  it("shows a trial with its end date and a Manage billing button", async () => {
    mockOpenPortal.mockResolvedValue({ success: true, url: "https://billing.stripe.com/p/session/test_1" });
    renderSection({
      ...NEW_BRAND,
      state: "trialing",
      hasCustomer: true,
      trial: "ineligible",
      subscription: {
        plan: "starter",
        planName: "Starter",
        interval: "month",
        status: "trialing",
        cancelAtPeriodEnd: false,
        trialEndLabel: "10 October 2026",
        periodEndLabel: "10 October 2026",
        graceEndLabel: null,
      },
    });
    expect(screen.getByText(/Free trial of Starter, billed monthly, until 10 October 2026/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Manage billing" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://billing.stripe.com/p/session/test_1"));
  });

  it("tells a past-due owner the date the grace ends", () => {
    renderSection({
      ...NEW_BRAND,
      state: "past_due_grace",
      hasCustomer: true,
      trial: "ineligible",
      subscription: {
        plan: "starter",
        planName: "Starter",
        interval: "month",
        status: "past_due",
        cancelAtPeriodEnd: false,
        trialEndLabel: null,
        periodEndLabel: "1 December 2026",
        graceEndLabel: "8 November 2026",
      },
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Update your payment details by 8 November 2026 to keep posting.");
  });

  it("shows a load failure as an error", () => {
    renderSection(null);
    expect(screen.getByRole("alert")).toHaveTextContent("Billing details could not be loaded");
  });
});

describe("returning from checkout when Stripe never confirms", () => {
  it("shows the plan picker again and drops checkout=success from the address", async () => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/settings?checkout=success");
    renderSection(NEW_BRAND, { checkoutReturn: "success" });

    for (let i = 0; i < 10; i += 1) await act(async () => void vi.advanceTimersByTime(4000));

    expect(screen.getByRole("button", { name: /free trial/ })).toBeTruthy();
    expect(screen.getByText(/has not confirmed your payment yet/)).toBeTruthy();
    expect(window.location.search).toBe("");
    vi.useRealTimers();
  });
});

describe("a brand in payment grace", () => {
  it("can ask Stripe again from the section", async () => {
    mockCheckAgain.mockResolvedValue({ success: true });
    renderSection({ ...REFUSED_TRIAL, state: "past_due_grace", trialRefusedRepeatCard: false });

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));

    await waitFor(() => expect(mockCheckAgain).toHaveBeenCalledWith({ accountId: BRAND }));
  });
});

describe("a refused Check again", () => {
  it("asks for the screen again", async () => {
    mockCheckAgain.mockResolvedValue({ success: false, error: "Could not check with Stripe." });
    renderSection(NEW_BRAND, { checkoutReturn: "success" });

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });
});
