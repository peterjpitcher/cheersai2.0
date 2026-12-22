import { PLATFORM_LABELS, type Platform } from '@/lib/platforms/registry';

export function formatPlatformLabel(
  platform: Platform | null | undefined,
): string {
  // Multi-platform drafts / legacy rows can have a null platform column.
  return platform ? PLATFORM_LABELS[platform] ?? "No platform" : "No platform";
}

export function formatStatusLabel(status: "draft" | "scheduled" | "queued" | "publishing" | "posted" | "failed") {
  return status.charAt(0).toUpperCase() + status.slice(1);
}
