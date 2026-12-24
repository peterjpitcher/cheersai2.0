import { Loader2 } from "lucide-react";

import type { UploadItem } from "@/features/library/use-media-upload";

function statusText(item: UploadItem): string {
  switch (item.status) {
    case "preparing":
      return "Resizing";
    case "uploading":
      return `Uploading ${item.percent}%`;
    case "saving":
      return "Saving";
    case "tagging":
      return "Auto-tagging";
    case "complete":
      return "Ready";
    default:
      return "Failed";
  }
}

/** Where each upload has got to, why one failed, and the way to try it again. */
export function UploadList({
  items,
  onRetry,
}: {
  items: UploadItem[];
  onRetry: (id: string) => void;
}): React.JSX.Element | null {
  if (!items.length) return null;

  return (
    <ul className="space-y-1.5" aria-label="Uploads">
      {items.map((item) => (
        <li
          key={item.id}
          className="rounded-[var(--r-md)] border border-[var(--c-line)] bg-[var(--c-card)] px-3 py-2 text-[13px]"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-[var(--c-ink)]">{item.name}</span>
            <span
              className={`inline-flex shrink-0 items-center gap-1 text-[12px] ${
                item.status === "error" ? "text-[var(--c-claret)]" : "text-[var(--c-ink-3)]"
              }`}
            >
              {item.status === "complete" || item.status === "error" ? null : (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              )}
              {statusText(item)}
            </span>
          </div>
          {item.status === "uploading" ? (
            <progress className="mt-1 h-1.5 w-full" max={100} value={item.percent} aria-label={`Sending ${item.name}`} />
          ) : null}
          {item.error ? (
            <p role="alert" className="mt-1 text-[12px] text-[var(--c-claret)]">
              {item.error}
            </p>
          ) : null}
          {item.canRetry ? (
            <button
              type="button"
              onClick={() => onRetry(item.id)}
              className="mt-1 min-h-11 rounded-[var(--r-md)] border border-[var(--c-line)] px-4 text-[13px] font-semibold text-[var(--c-ink-2)]"
            >
              Try again
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
