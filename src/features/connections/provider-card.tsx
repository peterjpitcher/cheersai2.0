import { Children, type ReactElement, type ReactNode } from "react";

import { CARD_STATE_LABELS, nextStepFor, type CardState } from "@/lib/connections/card-state";
import type { LastPosted } from "@/lib/connections/last-posted";
import { formatUkShortDateTime } from "@/lib/utils/date";

const STATE_STYLES: Record<CardState, string> = {
  connected: "bg-emerald-100 text-emerald-700",
  reconnect_soon: "bg-amber-100 text-amber-700",
  reconnect_needed: "bg-rose-100 text-rose-700",
  not_connected: "bg-slate-100 text-slate-700",
};

export interface ProviderCardProps {
  title: string;
  state: CardState;
  /** The Page, account or location that is connected. */
  who: string | null;
  lastPosted: LastPosted;
  canManage: boolean;
  /** False when the server is not set up for this provider, so nobody can connect it. */
  available?: boolean;
  /** Extra plain lines about this connection. */
  notes?: string[];
  /** Buttons, shown to owners only. */
  children?: ReactNode;
}

/** One card for every provider: who is connected, when it last posted, what to do next. */
export function ProviderCard({ title, state, who, lastPosted, canManage, available = true, notes = [], children }: ProviderCardProps): ReactElement {
  return (
    <article className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <span className={`inline-block rounded-full px-3 py-1 text-xs font-semibold ${STATE_STYLES[state]}`}>
        {CARD_STATE_LABELS[state]}
      </span>
      <h3 className="mt-4 text-lg font-semibold text-slate-900">{title}</h3>
      <p className="break-words text-sm text-slate-600">{state === "not_connected" ? "Nothing connected yet" : who}</p>

      <dl className="mt-4 text-sm text-slate-600">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <dt>Last posted</dt>
          <dd className="text-right">
            {lastPosted.lastPublishedUnknown
              ? "Could not load"
              : lastPosted.lastPublishedAt
                ? formatUkShortDateTime(lastPosted.lastPublishedAt)
                : "Nothing yet"}
          </dd>
        </div>
      </dl>

      <p className="mt-4 text-sm font-medium text-slate-800">{available || state === "connected" ? nextStepFor(state, canManage) : "Not available yet."}</p>
      {notes.map((note) => (
        <p key={note} className="mt-2 break-words text-xs text-slate-500">
          {note}
        </p>
      ))}

      {canManage && Children.toArray(children).length ? <div className="mt-6 flex flex-col gap-2">{children}</div> : null}
    </article>
  );
}
