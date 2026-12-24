import type { Metadata } from 'next';
import { unstable_rethrow } from "next/navigation";
import { Suspense } from "react";

import { getAdAccountSetupStatus } from "@/app/(app)/connections/actions-ads";
import { featureFlags } from "@/env";
import { isOwner } from "@/lib/auth/roles";
import { requireAuthContext } from "@/lib/auth/server";
import { ConnectionCards } from "@/features/connections/connection-cards";
import { ConnectionDiagnostics } from "@/features/connections/connection-diagnostics";
import { GoogleConnectionCard } from "@/features/connections/google-connection-card";
import { ConnectionOAuthHandler } from "@/features/connections/connection-oauth-handler";
import { LinkedInConnectionCard } from "@/features/connections/linkedin-connection-card";
import { PinterestConnectionCard } from "@/features/connections/pinterest-connection-card";
import { AdAccountSetup } from "@/features/campaigns/AdAccountSetup";
import { MetaConversionSetup } from "@/features/campaigns/MetaConversionSetup";
import { MetaBookingsWarning } from "@/features/notifications/meta-bookings-warning";
import { PageHeader } from "@/components/layout/PageHeader";
import { PanelError } from "@/components/layout/route-states";
import { createLogger } from "@/lib/logging";
import { toLoggableError } from "@/lib/logging/to-error";

export const metadata: Metadata = { title: 'Connections | Cheers' };

const logger = createLogger("connections");

export default async function ConnectionsPage() {
  const ctx = await requireAuthContext();
  const { features } = ctx;
  // Paid ads are a per-brand switch; brands without it never see the ads setup.
  // A failed read shows a note in the ads panel and leaves the accounts above it working.
  let adAccountStatus: Awaited<ReturnType<typeof getAdAccountSetupStatus>> | null = null;
  let adStatusFailed = false;
  if (features.paidAds) {
    try {
      adAccountStatus = await getAdAccountSetupStatus();
    } catch (error) {
      unstable_rethrow(error);
      logger.error("Meta Ads status could not be loaded", toLoggableError(error));
      adStatusFailed = true;
    }
  }

  return (
    <div className="flex flex-col h-full font-sans">
      <PageHeader
        title="Connections"
        description="The accounts your posts go out to."
      />

      <div
        className="rounded-xl p-4 md:p-6 space-y-8"
        style={{
          backgroundColor: "var(--c-card)",
          border: "1px solid var(--c-line)",
          boxShadow: "var(--sh-sm)",
        }}
      >
        <Suspense fallback={null}>
          <ConnectionOAuthHandler />
        </Suspense>

        <section className="space-y-4">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold" style={{ color: "var(--c-ink)" }}>Connected accounts</h2>
            <p className="text-sm" style={{ color: "var(--c-ink-3)" }}>We email you when one needs reconnecting.</p>
          </div>
          <ConnectionCards canManage={isOwner(ctx)}>
            {/* Brands with the googlePosts switch only; renders nothing otherwise. */}
            {features.googlePosts ? <GoogleConnectionCard canManage={isOwner(ctx)} /> : null}
            {features.linkedin ? <LinkedInConnectionCard canManage={isOwner(ctx)} /> : null}
            {features.pinterest ? <PinterestConnectionCard canManage={isOwner(ctx)} /> : null}
          </ConnectionCards>
        </section>

        {features.paidAds ? (
          <Suspense fallback={null}>
            <MetaBookingsWarning />
          </Suspense>
        ) : null}

        {adStatusFailed ? <PanelError what="Your Meta Ads connection" /> : null}

        {adAccountStatus ? (
          <section className="space-y-4">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold" style={{ color: "var(--c-ink)" }}>Meta Ads (Campaigns)</h2>
              <p className="text-sm" style={{ color: "var(--c-ink-3)" }}>Connect your Meta Ads account to create and manage paid campaigns.</p>
            </div>
            <Suspense fallback={null}>
              <AdAccountSetup initialStatus={adAccountStatus} canManage={isOwner(ctx)} />
            </Suspense>
            {adAccountStatus.setupComplete && isOwner(ctx) ? (
              <MetaConversionSetup status={adAccountStatus} />
            ) : null}
          </section>
        ) : null}

        {featureFlags.connectionDiagnostics && isOwner(ctx) ? (
          <Suspense fallback={null}>
            <ConnectionDiagnostics />
          </Suspense>
        ) : null}
      </div>
    </div>
  );
}
