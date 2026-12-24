import { PLATFORM_LABELS, type Platform } from '@/lib/platforms/registry';
import { STATUS_LABELS, toDisplayStatus } from '@/lib/planner/status';

export function formatPlatformLabel(
  platform: Platform | null | undefined,
): string {
  // Multi-platform drafts / legacy rows can have a null platform column.
  return platform ? PLATFORM_LABELS[platform] ?? "No platform" : "No platform";
}

export function formatStatusLabel(status: "draft" | "scheduled" | "queued" | "publishing" | "posted" | "failed") {
  return STATUS_LABELS[toDisplayStatus(status)];
}
