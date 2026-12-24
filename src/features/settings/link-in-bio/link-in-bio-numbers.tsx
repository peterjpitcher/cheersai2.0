import { STATS_DAYS, type LinkPageStats } from "@/lib/link-in-bio/stats";

function Counts({ title, rows }: { title: string; rows: Array<{ label: string; count: number }> }) {
  return (
    <div className="min-w-0 space-y-2">
      <h5 className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>{title}</h5>
      <ul className="space-y-1 text-sm" style={{ color: "var(--c-ink-3)" }}>
        {rows.map((row) => (
          <li key={row.label} className="flex justify-between gap-3">
            <span className="min-w-0 break-words">{row.label}</span>
            <span className="tabular-nums" style={{ color: "var(--c-ink)" }}>{row.count}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function LinkInBioNumbers({ stats }: { stats: LinkPageStats }) {
  if (stats.status === "no_page") return null;

  return (
    <section
      aria-label="Page numbers"
      className="space-y-4 p-4"
      style={{ border: "1px solid var(--c-line)", borderRadius: "var(--r-xl)", backgroundColor: "var(--c-paper)" }}
    >
      <h4 className="text-base font-semibold" style={{ color: "var(--c-ink)" }}>Last {STATS_DAYS} days</h4>
      {stats.status === "error" ? (
        <p role="alert" className="text-sm" style={{ color: "var(--c-claret)" }}>
          The numbers could not be loaded. Refresh the page to try again.
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3">
            {[["Page views", stats.numbers.views], ["Taps", stats.numbers.taps]].map(([label, value]) => (
              <div key={label}>
                <dt className="text-sm" style={{ color: "var(--c-ink-3)" }}>{label}</dt>
                <dd className="text-2xl font-semibold tabular-nums" style={{ color: "var(--c-ink)" }}>{value}</dd>
              </div>
            ))}
          </dl>
          {stats.numbers.taps ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <Counts title="Taps by button" rows={stats.numbers.byKind} />
              <Counts title="Top links" rows={stats.numbers.topLinks} />
            </div>
          ) : (
            <p className="text-sm" style={{ color: "var(--c-ink-3)" }}>No taps yet.</p>
          )}
          {stats.numbers.linksFrom !== undefined ? (
            <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>
              Top links are worked out from the latest {stats.numbers.linksFrom.toLocaleString("en-GB")} taps only.
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
