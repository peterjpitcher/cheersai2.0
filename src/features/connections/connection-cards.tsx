import type { ReactNode } from "react";

import Link from "next/link";

import { ChangePageButton } from "@/features/connections/change-page-button";
import { ConnectionDisconnectButton } from "@/features/connections/connection-disconnect-button";
import { ConnectionMetadataForm } from "@/features/connections/connection-metadata-form";
import { ConnectionOAuthButton } from "@/features/connections/connection-oauth-button";
import { listConnectionSummaries } from "@/lib/connections/data";
import { formatUkDate, formatUkDateTime } from "@/lib/utils/date";

const STATUS_STYLES: Record<string, string> = {
  active: "bg-emerald-100 text-emerald-700",
  expiring: "bg-amber-100 text-amber-700",
  needs_action: "bg-rose-100 text-rose-700",
};

const ISSUE_STYLES = {
  error: "border-rose-200 bg-rose-50 text-rose-700",
  warning: "border-amber-200 bg-amber-50 text-amber-700",
} as const;

const PROVIDER_LABELS = {
  facebook: "Facebook Page",
  instagram: "Instagram Business",
} as const;

const PROVIDER_DOC_LINKS = {
  facebook: "https://developers.facebook.com/docs/pages/publishing/",
  instagram: "https://developers.facebook.com/docs/instagram-api/guides/content-publishing/",
} as const;

const METADATA_FIELDS = {
  facebook: {
    label: "Facebook Page ID",
    helper: "Find this in the Page settings → About section; used for Graph API publishing.",
    placeholder: "1234567890",
    key: "pageId",
  },
  instagram: {
    label: "Instagram Business Account ID",
    helper: "Required for Instagram Graph publishing. Retrieve via Facebook Business Manager.",
    placeholder: "178414...",
    key: "igBusinessId",
  },
} as const;

interface ConnectionCardsProps {
  /** Owners only (decision D4); the server action enforces it too. */
  canDisconnect: boolean;
  /** Owners only (decision D4): Change Page runs the Page chooser. */
  canChangePage?: boolean;
  /**
   * An extra card at the end of the grid: the Google card, which renders
   * nothing unless the brand has Google posting switched on.
   */
  children?: ReactNode;
}

export async function ConnectionCards({ canDisconnect, canChangePage = false, children }: ConnectionCardsProps) {
  const connections = await listConnectionSummaries();
  // Facebook is the anchor: while it is connected, Instagram uses its Page and
  // the Page is changed from the Facebook card only.
  const facebookConnected = connections.some(
    (connection) => connection.provider === "facebook" && connection.hasAccessToken,
  );

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {connections.map((connection) => {
        const statusStyle = STATUS_STYLES[connection.status];
        const providerLabel = PROVIDER_LABELS[connection.provider];
        const metadataConfig = METADATA_FIELDS[connection.provider];
        const metadataRecord = (connection.metadata ?? {}) as Record<string, unknown>;
        const metadataValue =
          typeof metadataRecord[metadataConfig.key] === "string"
            ? (metadataRecord[metadataConfig.key] as string)
            : "";
        const metadataMissing = !connection.metadataValid;
        const helperText = metadataMissing
          ? `Required: ${metadataConfig.helper}`
          : metadataConfig.helper;
        const blockingIssues = connection.issues.filter((issue) => issue.severity === "error");
        const warningIssues = connection.issues.filter((issue) => issue.severity === "warning");
        const followsFacebookPage = connection.provider === "instagram" && facebookConnected;
        const showChangePage = canChangePage && connection.hasAccessToken && !followsFacebookPage;

        return (
          <article
            key={connection.provider}
            className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
          >
            <span className={`inline-block rounded-full px-3 py-1 text-xs font-semibold capitalize ${statusStyle}`}>
              {connection.status.replace("_", " ")}
            </span>
            <h3 className="mt-4 text-lg font-semibold text-slate-900">{providerLabel}</h3>
            <p className="text-sm text-slate-600">{connection.displayName}</p>
            {followsFacebookPage ? (
              <p className="mt-1 text-xs text-slate-500">
                Uses the Page connected to Facebook. To change it, use Change Page on the Facebook card.
              </p>
            ) : null}

            {blockingIssues.length || warningIssues.length ? (
              <div className="mt-3 space-y-2">
                {blockingIssues.map((issue) => (
                  <p
                    key={issue.code}
                    className={`rounded-xl border px-3 py-2 text-xs font-semibold ${ISSUE_STYLES.error}`}
                  >
                    {issue.message}
                  </p>
                ))}
                {warningIssues.map((issue) => (
                  <p
                    key={issue.code}
                    className={`rounded-xl border px-3 py-2 text-xs font-semibold ${ISSUE_STYLES.warning}`}
                  >
                    {issue.message}
                  </p>
                ))}
              </div>
            ) : null}

            <dl className="mt-4 space-y-2 text-xs text-slate-500">
              <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <dt>Publishing</dt>
                <dd className="text-right">{connection.ready ? "Ready" : "Action needed"}</dd>
              </div>
              <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <dt>Access token</dt>
                <dd className="text-right">{connection.hasAccessToken ? "Stored" : "Missing"}</dd>
              </div>
              {connection.lastPublishedAt || connection.lastPublishedUnknown ? (
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                  <dt>Last published</dt>
                  <dd className="text-right">
                    {connection.lastPublishedAt ? formatUkDateTime(connection.lastPublishedAt) : "Could not load"}
                  </dd>
                </div>
              ) : null}
              <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <dt>Token expiry</dt>
                <dd className="text-right">
                  <TokenExpiryLabel provider={connection.provider} expiresAt={connection.expiresAt} />
                </dd>
              </div>
            </dl>
            <div className="mt-6">
              <ConnectionMetadataForm
                provider={connection.provider}
                label={metadataConfig.label}
                helper={helperText}
                placeholder={metadataConfig.placeholder}
                defaultValue={metadataValue}
                invalid={metadataMissing}
              />
            </div>
            <div className="mt-6 flex flex-col gap-2">
              <ConnectionOAuthButton
                provider={connection.provider}
                status={connection.status}
                hasAccessToken={connection.hasAccessToken}
              />
              {showChangePage ? <ChangePageButton provider={connection.provider} /> : null}
              {canDisconnect && connection.hasAccessToken ? (
                <ConnectionDisconnectButton provider={connection.provider} />
              ) : null}
              <Link
                href={PROVIDER_DOC_LINKS[connection.provider]}
                target="_blank"
                className="text-xs font-medium text-slate-500 underline"
              >
                Provider limits & docs
              </Link>
            </div>
          </article>
        );
      })}
      {children}
    </div>
  );
}

/** Facebook/Instagram publishing uses Page tokens; null expiry is indefinite for these providers. */
const NEVER_EXPIRING_PROVIDERS = ["facebook", "instagram"];
const EXPIRY_WARNING_DAYS = 7;

function TokenExpiryLabel({ provider, expiresAt }: { provider: string; expiresAt?: string }) {
  'use no memo';

  if (!expiresAt) {
    if (NEVER_EXPIRING_PROVIDERS.includes(provider)) {
      return <span className="text-emerald-600">Does not expire</span>;
    }
    return <span className="text-amber-600">Unknown expiry</span>;
  }

  const expiryDate = new Date(expiresAt);
  // eslint-disable-next-line react-hooks/purity -- server component renders once; Date.now() is safe
  const now = Date.now();

  if (expiryDate.getTime() <= now) {
    return <span className="font-semibold text-rose-600">Expired — reconnect required</span>;
  }

  const daysUntil = Math.ceil((expiryDate.getTime() - now) / (1000 * 60 * 60 * 24));
  const formatted = formatUkDate(expiryDate);

  if (daysUntil <= EXPIRY_WARNING_DAYS) {
    return <span className="font-semibold text-amber-600">Expires {formatted}</span>;
  }

  return <span>{formatted}</span>;
}
