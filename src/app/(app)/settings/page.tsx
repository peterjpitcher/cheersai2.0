import type { Metadata } from 'next';
import { unstable_rethrow } from "next/navigation";

import { PageHeader } from "@/components/layout/PageHeader";
import { BrandVoiceForm } from "@/features/settings/brand-voice-form";
import { PasswordForm } from "@/features/settings/password-form";
import { PostingDefaultsForm } from "@/features/settings/posting-defaults-form";
import { ManagementConnectionForm } from "@/features/settings/management-connection-form";
import { LinkInBioSettingsSection } from "@/features/settings/link-in-bio";
import { getLinkInBioProfileWithTiles } from "@/lib/link-in-bio/profile";
import { getLinkPageStats } from "@/lib/link-in-bio/stats";
import { listMediaAssets } from "@/lib/library/data";
import { getManagementConnectionSummary } from "@/lib/management-app/data";
import { getOwnerSettings } from "@/lib/settings/data";
import { requireAuthContext } from "@/lib/auth/server";
import { listTeam, listTeamInvitations } from "@/app/(app)/settings/team-actions";
import { TeamSection } from "@/features/settings/team-section";
import { BillingSection, type CheckoutReturn } from "@/features/settings/billing-section";
import { BILLING_TRIAL_DAYS, billingPlanOptions, getBillingOverview } from "@/lib/billing/overview";
import { getSelfServeSignupSwitch } from "@/lib/signup/switch";
import { VenueDataSection } from "@/features/settings/venue-data-section";
import { isBrandOwnerMember } from "@/lib/settings/owner-access";
import { PanelError } from "@/components/layout/route-states";
import { ScrollToHash } from "@/components/layout/scroll-to-hash";
import { createLogger } from "@/lib/logging";
import { toLoggableError } from "@/lib/logging/to-error";
import type { Settled } from "@/lib/supabase/read";

export const metadata: Metadata = { title: 'Settings | Cheers' };

const logger = createLogger("settings");

interface SettingsPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

async function readPanel<T>(panel: string, read: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await read() };
  } catch (error) {
    unstable_rethrow(error);
    logger.error(`${panel} could not be loaded`, toLoggableError(error));
    return { ok: false };
  }
}

function readCheckoutReturn(value: string | string[] | undefined): CheckoutReturn {
  return value === "success" || value === "cancelled" ? value : null;
}

export default async function SettingsPage({ searchParams }: SettingsPageProps) {
  // The management-app import is a per-brand switch, off by default, and only
  // owners see or change its connection.
  const { features, role, supabase, accountId, user } = await requireAuthContext();
  const params = searchParams ? await searchParams : {};
  // Each panel reads on its own, so one failure shows a note in that panel and
  // leaves the rest of the page (Billing above all) working.
  const [settings, managementConnection, linkInBioData, mediaAssets, team, invitations, billing, signupSwitch, linkPageStats] = await Promise.all([
    readPanel("settings", () => getOwnerSettings()),
    features.managementImport && role === "owner"
      ? readPanel("management app connection", () => getManagementConnectionSummary())
      : Promise.resolve(null),
    readPanel("link in bio", () => getLinkInBioProfileWithTiles()),
    readPanel("media library", () => listMediaAssets({ excludeTags: ["Tournament"], includeSystemAssets: true })),
    readPanel("team", () => listTeam()),
    // Owners only. A failed read shows a note in the Team section, not a broken page.
    role === "owner"
      ? listTeamInvitations().catch((error: unknown) => {
          unstable_rethrow(error);
          logger.error("team invitations lookup failed", toLoggableError(error));
          return null;
        })
      : Promise.resolve([]),
    // A billing lookup failure shows an error in the Billing section, not a broken page.
    getBillingOverview(supabase, accountId).catch((error: unknown) => {
      logger.error("billing overview failed", toLoggableError(error));
      return null;
    }),
    // Never throws: unreadable counts as off.
    getSelfServeSignupSwitch(),
    // Never throws: a failed read shows a note in the numbers panel.
    getLinkPageStats(accountId),
  ]);

  // Owners' "Download my data" and "Ask us to close this venue" (spec section 5,
  // "Later (P10)"; they replace P10's "email us" line). Shown only while
  // self-serve sign-up is on, so nothing changes for existing brands before
  // opening, and only to a real owner: an account_members row with role owner,
  // not a super-admin's implied owner role (operators export from Admin). The
  // export route and the closure action check both again. A failed lookup
  // hides the section.
  const showVenueDataSection =
    role === "owner" &&
    signupSwitch === "open" &&
    (await isBrandOwnerMember(supabase, accountId, user.id).catch((error: unknown) => {
      logger.error("owner membership lookup failed", toLoggableError(error));
      return false;
    }));

  // Comped brands (our own venues) only ever see "Included, no
  // billing", so their Billing section sits at the bottom; for everyone else it
  // comes first, which is also where Checkout returns to.
  const billingFirst = billing?.state !== "comped";
  const billingSection = (
    <section
      id="billing"
      className="rounded-xl p-6 md:p-8 space-y-6"
      style={{
        backgroundColor: "var(--c-card)",
        border: "1px solid var(--c-line)",
        boxShadow: "var(--sh-sm)",
      }}
    >
      <div className="space-y-1">
        <h2 className="text-xl font-semibold" style={{ color: "var(--c-ink)" }}>Billing</h2>
        <p className="text-sm" style={{ color: "var(--c-ink-3)" }}>
          Your plan, payments and invoices. Prices exclude VAT.
        </p>
      </div>
      <BillingSection
        accountId={accountId}
        overview={billing}
        plans={billingPlanOptions()}
        canManage={role === "owner"}
        checkoutReturn={readCheckoutReturn(params.checkout)}
        trialDays={BILLING_TRIAL_DAYS}
      />
    </section>
  );

  return (
    <div className="space-y-8 font-sans">
      <PageHeader
        title="Settings"
        description="Configure brand voice, posting defaults, and notification preferences."
      />

      {billingFirst ? billingSection : null}

      <section
        className="rounded-xl p-6 md:p-8 space-y-6"
        style={{
          backgroundColor: "var(--c-card)",
          border: "1px solid var(--c-line)",
          boxShadow: "var(--sh-sm)",
        }}
      >
        <div className="space-y-1">
          <h2 className="text-xl font-semibold" style={{ color: "var(--c-ink)" }}>Brand voice</h2>
          <p className="text-sm" style={{ color: "var(--c-ink-3)" }}>
            Control tone, key phrases, and platform signatures that guide AI outputs.
          </p>
        </div>
        {settings.ok ? <BrandVoiceForm data={settings.value.brand} /> : <PanelError what="Your brand voice" />}
      </section>

      <section
        className="rounded-xl p-6 md:p-8 space-y-6"
        style={{
          backgroundColor: "var(--c-card)",
          border: "1px solid var(--c-line)",
          boxShadow: "var(--sh-sm)",
        }}
      >
        <div className="space-y-1">
          <h2 className="text-xl font-semibold" style={{ color: "var(--c-ink)" }}>Posting defaults</h2>
          <p className="text-sm" style={{ color: "var(--c-ink-3)" }}>
            Define scheduling rules, banner defaults, and email alerts for issues.
          </p>
        </div>
        {settings.ok ? <PostingDefaultsForm data={settings.value.posting} /> : <PanelError what="Your posting defaults" />}
      </section>

      <section
        id="team"
        className="rounded-xl p-6 md:p-8 space-y-6"
        style={{
          backgroundColor: "var(--c-card)",
          border: "1px solid var(--c-line)",
          boxShadow: "var(--sh-sm)",
        }}
      >
        <div className="space-y-1">
          <h2 className="text-xl font-semibold" style={{ color: "var(--c-ink)" }}>Team</h2>
          <p className="text-sm" style={{ color: "var(--c-ink-3)" }}>
            Owners manage billing, people and connections. Members create and schedule posts.
          </p>
        </div>
        {team.ok ? (
          <TeamSection members={team.value} invitations={invitations} canManage={role === "owner"} />
        ) : (
          <PanelError what="Your team" />
        )}
      </section>

      {managementConnection ? (
      <section
        className="rounded-xl p-6 md:p-8 space-y-6"
        style={{
          backgroundColor: "var(--c-card)",
          border: "1px solid var(--c-line)",
          boxShadow: "var(--sh-sm)",
        }}
      >
        <div className="space-y-1">
          <h2 className="text-xl font-semibold" style={{ color: "var(--c-ink)" }}>Management app connection</h2>
          <p className="text-sm" style={{ color: "var(--c-ink-3)" }}>
            Connect your booking system so you can import events and promotions.
          </p>
        </div>
        {managementConnection.ok ? (
          <ManagementConnectionForm data={managementConnection.value} />
        ) : (
          <div id="management-app-connection"><PanelError what="The management app connection" /></div>
        )}
      </section>
      ) : null}

      <div
        id="link-in-bio"
        className="rounded-xl p-6 md:p-8"
        style={{
          backgroundColor: "var(--c-card)",
          border: "1px solid var(--c-line)",
          boxShadow: "var(--sh-sm)",
        }}
      >
        {mediaAssets.ok ? null : <PanelError what="Your pictures" />}
        {linkInBioData.ok ? (
          <LinkInBioSettingsSection
            profile={linkInBioData.value.profile}
            tiles={linkInBioData.value.tiles}
            mediaAssets={mediaAssets.ok ? mediaAssets.value : []}
            stats={linkPageStats}
          />
        ) : (
          <PanelError what="Your link in bio page" />
        )}
      </div>

      {billingFirst ? null : billingSection}

      <section
        id="password"
        className="rounded-xl p-6 md:p-8 space-y-6"
        style={{
          backgroundColor: "var(--c-card)",
          border: "1px solid var(--c-line)",
          boxShadow: "var(--sh-sm)",
        }}
      >
        <div className="space-y-1">
          <h2 className="text-xl font-semibold" style={{ color: "var(--c-ink)" }}>Your password</h2>
          <p className="text-sm" style={{ color: "var(--c-ink-3)" }}>
            For your own sign-in, {user.email}. It is the same for every venue you belong to.
          </p>
        </div>
        <PasswordForm />
      </section>

      {showVenueDataSection ? (
        <section
          id="your-data"
          className="rounded-xl p-6 md:p-8"
          style={{
            backgroundColor: "var(--c-card)",
            border: "1px solid var(--c-line)",
            boxShadow: "var(--sh-sm)",
          }}
        >
          <VenueDataSection accountId={accountId} />
        </section>
      ) : null}

      <ScrollToHash />
    </div>
  );
}
