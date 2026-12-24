/**
 * The planner's status filters: which stored statuses each chip stands for.
 * Used by the calendar, the agenda and the `?status=` address parameter.
 */
import type { ContentStatus } from "@/types/content";

export type PlannerItemStatus = ContentStatus;

export type PlannerStatusFilterValue = "draft" | "scheduled" | "posted" | "failed";

export const STATUS_FILTER_OPTIONS: Array<{
  value: PlannerStatusFilterValue;
  label: string;
  status: ContentStatus[];
}> = [
  { value: "draft", label: "Draft", status: ["draft"] },
  // `approved` and `review` show as Scheduled on their rows, so they filter as it too.
  { value: "scheduled", label: "Scheduled", status: ["scheduled", "queued", "publishing", "approved", "review"] },
  // Google tiles call a sent post `published`.
  { value: "posted", label: "Posted", status: ["posted", "published"] },
  { value: "failed", label: "Failed", status: ["failed"] },
];

export const STATUS_FILTER_VALUE_TO_STATUS = STATUS_FILTER_OPTIONS.reduce<Record<PlannerStatusFilterValue, ContentStatus[]>>(
  (accumulator, option) => {
    accumulator[option.value] = option.status;
    return accumulator;
  },
  {} as Record<PlannerStatusFilterValue, ContentStatus[]>,
);

export const STATUS_QUERY_ALIASES: Record<string, PlannerStatusFilterValue> = {
  draft: "draft",
  drafts: "draft",
  scheduled: "scheduled",
  schedule: "scheduled",
  queued: "scheduled",
  approved: "scheduled",
  review: "scheduled",
  publishing: "scheduled",
  failed: "failed",
  failure: "failed",
  filed: "failed",
  error: "failed",
  posted: "posted",
  published: "posted",
  publish: "posted",
  completed: "posted",
  complete: "posted",
};

/** True when no chip is ticked, or the status belongs to a ticked one. */
export function matchesStatusFilter(status: ContentStatus, selected: PlannerStatusFilterValue[]): boolean {
  return !selected.length || selected.some((value) => STATUS_FILTER_VALUE_TO_STATUS[value].includes(status));
}
