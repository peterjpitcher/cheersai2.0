/** The four things a connection can be, and the words for each. Shared by every card, dot and toast. */

export type CardState = "connected" | "reconnect_soon" | "reconnect_needed" | "not_connected";

export const CARD_STATE_LABELS: Record<CardState, string> = {
  connected: "Connected",
  reconnect_soon: "Reconnect soon",
  reconnect_needed: "Reconnect needed",
  not_connected: "Not connected",
};

/** With nothing stored (never connected, or disconnected on purpose) it is simply not connected. */
export function cardState(hasToken: boolean, status: "active" | "expiring" | "needs_action"): CardState {
  if (!hasToken) return "not_connected";
  if (status === "needs_action") return "reconnect_needed";
  return status === "expiring" ? "reconnect_soon" : "connected";
}

export function nextStepFor(state: CardState, canManage: boolean): string {
  if (state === "connected") return "Nothing to do.";
  if (!canManage) {
    return state === "not_connected" ? "Ask an owner to connect this." : "Ask an owner to reconnect this.";
  }
  if (state === "not_connected") return "Connect to start posting.";
  if (state === "reconnect_soon") return "Reconnect soon so posts keep going out.";
  return "Reconnect so posts can go out again.";
}
