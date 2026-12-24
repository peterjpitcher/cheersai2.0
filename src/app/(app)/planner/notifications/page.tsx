import type { Metadata } from 'next';
import Link from "next/link";

import { listNotificationHistory } from "@/lib/planner/notifications";
import { mapCategoryToLevel } from "@/lib/planner/data";
import { PageHeader } from "@/components/layout/PageHeader";
import { ActivityCard, type PlannerActivityItem } from "@/features/planner/activity-feed";

export const metadata: Metadata = { title: 'Notifications | Cheers' };

export default async function PlannerNotificationsPage() {
  const notifications = await listNotificationHistory();

  return (
    <div className="flex flex-col gap-6 h-full font-sans">
      <PageHeader
        title="Notification history"
        description="What has been posted and anything that needs you. Dismissed items are kept. Entries drop off after 100 items."
        action={
          <Link
            href="/planner"
            className="inline-flex min-h-11 items-center text-sm font-semibold underline"
            style={{ color: "var(--c-ink-3)" }}
          >
            Back to planner
          </Link>
        }
      />
      <div className="max-w-4xl">
        <div className="space-y-3">
          {notifications.length === 0 ? (
            <p
              className="rounded-lg border border-dashed p-6 text-sm"
              style={{
                borderColor: "var(--c-line)",
                backgroundColor: "var(--c-card)",
                color: "var(--c-ink-3)",
              }}
            >
              No notifications recorded yet.
            </p>
          ) : null}
          {notifications.map((notification) => {
            const item: PlannerActivityItem = {
              id: notification.id,
              message: notification.message,
              timestamp: notification.createdAt,
              level: mapCategoryToLevel(notification.category),
              category: notification.category,
              metadata: notification.metadata,
              readAt: notification.readAt,
            };

            return (
              <ActivityCard
                key={notification.id}
                item={item}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
