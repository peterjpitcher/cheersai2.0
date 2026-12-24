"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import {
  disconnectAdAccount,
  fetchAdAccounts,
  selectAdAccount,
  startAdsOAuth,
  type AdAccountSetupStatus,
} from "@/app/(app)/connections/actions-ads";
import { useConfirm } from '@/components/ui/confirm-dialog';
import { useToast } from "@/components/providers/toast-provider";
import { adsConnectErrorMessage } from "@/lib/connections/messages";

const TRY_AGAIN = "Please try again.";
const ACCOUNTS_LOAD_FAILED = "We could not load your ad accounts. Please refresh the page to try again.";

interface AdAccountSetupProps {
  initialStatus: AdAccountSetupStatus;
  /** Owners only; the server actions enforce it too. */
  canManage: boolean;
}

const STOPPED_CONFIRMATION =
  "Have you stopped every campaign in Ads Manager? CheersAI cannot pause them, so anything still running carries on spending.";

const DISCONNECT_CONFIRMATION =
  "CheersAI will delete its access to your ad account and your Conversions API token. " +
  "You won't be able to create or manage campaigns, and booking conversions stop reaching Meta, until you reconnect and re-enter the token.";

interface AdAccountOption {
  id: string;
  name: string;
  currency: string;
  timezoneName: string;
}

export function AdAccountSetup({ initialStatus, canManage }: AdAccountSetupProps) {
  const toast = useToast();
  const { confirm, confirmDialog } = useConfirm();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [isPendingOAuth, startOAuthTransition] = useTransition();
  const [isPendingSelect, startSelectTransition] = useTransition();
  const [isPendingDisconnect, startDisconnectTransition] = useTransition();

  const [accounts, setAccounts] = useState<AdAccountOption[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [selectingAccountId, setSelectingAccountId] = useState<string | null>(null);

  // Derive connected state from either initialStatus or the ads_step URL param
  // (the callback redirects to ?ads_step=select_account after a successful token exchange)
  const adsStep = searchParams.get("ads_step");
  const adsError = searchParams.get("ads_error");
  const isConnected = initialStatus.connected || adsStep === "select_account";

  useEffect(() => {
    if (adsStep === "reconnected") {
      toast.success("Meta Ads reconnected");
    }
  }, [adsStep, toast]);

  // Show the OAuth callback's failure, as plain words for its code
  useEffect(() => {
    if (adsError) {
      toast.error("Meta Ads connection failed", { description: adsConnectErrorMessage(adsError) });
    }
  }, [adsError, toast]);

  // Fetch ad accounts when connected but setup not complete
  useEffect(() => {
    if (!isConnected || initialStatus.setupComplete || !canManage) return;

    setLoadingAccounts(true);
    fetchAdAccounts()
      .then((result) => {
        if (result.success) {
          setAccounts(result.accounts);
        } else {
          setAccountsError(result.error);
        }
      })
      .catch(() => {
        // A thrown server action reaches the browser as technical text: never show it.
        setAccountsError(ACCOUNTS_LOAD_FAILED);
      })
      .finally(() => {
        setLoadingAccounts(false);
      });
  }, [isConnected, initialStatus.setupComplete, canManage]);

  const handleConnectClick = (campaignsStopped = false) => {
    startOAuthTransition(async () => {
      try {
        const result = await (campaignsStopped ? startAdsOAuth({ campaignsStopped }) : startAdsOAuth());
        if (!result?.url) {
          toast.error("Could not open Facebook", { description: TRY_AGAIN });
          return;
        }
        toast.success("Redirecting to Meta…");
        window.location.href = result.url;
      } catch {
        toast.error("Could not open Facebook", { description: TRY_AGAIN });
      }
    });
  };

  const handleSelectAccount = (metaAccountId: string, accountName: string) => {
    if (selectingAccountId) return;

    setSelectingAccountId(metaAccountId);
    startSelectTransition(async () => {
      try {
        const result = await selectAdAccount(metaAccountId);
        if (result.error) {
          toast.error("Could not select ad account", { description: result.error });
          return;
        } else {
          toast.success(`Ad account "${accountName}" selected`);
          router.replace("/connections");
          router.refresh();
        }
      } catch {
        toast.error("Could not select ad account", { description: TRY_AGAIN });
      } finally {
        setSelectingAccountId(null);
      }
    });
  };

  const handleDisconnectClick = async () => {
    const agreed = await confirm({
      title: "Disconnect Meta Ads?",
      description: DISCONNECT_CONFIRMATION,
      confirmLabel: "Disconnect Meta Ads",
    });
    if (!agreed) return;

    startDisconnectTransition(async () => {
      try {
        let result = await disconnectAdAccount();
        if (result.needsConfirmation) {
          const stopped = await confirm({ title: "Are your campaigns stopped?", description: result.error ?? "", confirmLabel: "Disconnect anyway" });
          if (!stopped) return;
          result = await disconnectAdAccount({ campaignsStopped: true });
        }
        if (result.error) {
          toast.error("Could not disconnect Meta Ads", { description: result.error });
          return;
        }
        toast.success("Meta Ads disconnected");
        // Drops any ?ads_step=select_account, which would otherwise keep the
        // account picker showing.
        router.replace("/connections");
        router.refresh();
      } catch {
        toast.error("Could not disconnect Meta Ads", { description: TRY_AGAIN });
      }
    });
  };

  const disconnectButton = canManage ? (
    <button
      type="button"
      onClick={() => void handleDisconnectClick()}
      disabled={isPendingDisconnect}
      className="min-h-11 shrink-0 rounded-full border px-4 py-2 text-sm font-semibold transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
      style={{ borderColor: 'var(--c-claret)', color: 'var(--c-claret)', backgroundColor: 'var(--c-card)' }}
    >
      {isPendingDisconnect ? "Disconnecting…" : "Disconnect"}
    </button>
  ) : null;

  const connectButton = (label: string) =>
    canManage ? (
      <button
        type="button"
        onClick={() => handleConnectClick()}
        disabled={isPendingOAuth}
        className="min-h-11 shrink-0 rounded-full px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
        style={{ backgroundColor: 'var(--c-orange)', color: 'white' }}
      >
        {isPendingOAuth ? "Redirecting…" : label}
      </button>
    ) : null;

  // Neither the old sign-in nor the new one can reach the campaigns' ad account.
  const stoppedButton =
    canManage && adsError === "confirm_stopped" ? (
      <button
        type="button"
        onClick={() => {
          void confirm({
            title: "Have you stopped them?",
            description: STOPPED_CONFIRMATION,
            confirmLabel: "Yes, carry on",
          }).then((yes) => {
            if (yes) handleConnectClick(true);
          });
        }}
        disabled={isPendingOAuth}
        className="min-h-11 shrink-0 rounded-full border px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
        style={{ borderColor: 'var(--c-claret)', color: 'var(--c-claret)', backgroundColor: 'var(--c-card)' }}
      >
        I have stopped them, carry on
      </button>
    ) : null;

  // Setup complete state
  if (initialStatus.setupComplete) {
    const { needsReconnect, tokenExpiringSoon } = initialStatus;
    const heading = needsReconnect
      ? "Meta Ads: reconnect needed"
      : tokenExpiringSoon
        ? "Meta Ads: reconnect soon"
        : "Meta Ads connected";
    const next = needsReconnect
      ? "Reconnect so your campaigns can be checked and managed."
      : tokenExpiringSoon
        ? "Reconnect before the sign-in runs out, or your campaigns stop being managed."
        : "Your ad account is selected. Reconnect if campaigns stop updating.";
    const ownerNext = canManage ? next : needsReconnect || tokenExpiringSoon ? "Ask an owner to reconnect Meta Ads." : "Your ad account is selected.";
    const warn = needsReconnect || tokenExpiringSoon;
    return (
      <>
      {confirmDialog}
      <div
        className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-start sm:justify-between"
        style={{
          borderRadius: 'var(--r-lg)',
          border: `1px solid ${warn ? 'var(--c-claret)' : 'var(--c-status-posted-bg)'}`,
          backgroundColor: warn ? 'var(--c-card)' : 'var(--c-status-posted-bg)',
        }}
      >
        <div className="space-y-0.5">
          <p className="text-sm font-semibold" style={{ color: warn ? 'var(--c-claret)' : 'var(--c-status-posted-fg)' }}>
            {heading}
          </p>
          <p className="text-xs" style={{ color: warn ? 'var(--c-ink-2)' : 'var(--c-status-posted-fg)' }}>
            {ownerNext}
          </p>
        </div>
        <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
          {stoppedButton}
          {connectButton("Reconnect")}
          {disconnectButton}
        </div>
      </div>
      </>
    );
  }

  if (!canManage) {
    return (
      <p className="text-sm" style={{ color: 'var(--c-ink-3)' }}>
        Meta Ads is not set up. Ask an owner to connect it.
      </p>
    );
  }

  // Connected but ad account not yet selected
  if (isConnected) {
    return (
      <div className="space-y-3">
        {confirmDialog}
        <p className="text-sm" style={{ color: 'var(--c-ink-3)' }}>
          Choose which ad account to use for campaigns:
        </p>

        {loadingAccounts && (
          <p className="text-sm" style={{ color: 'var(--c-ink-3)' }}>Loading ad accounts…</p>
        )}

        {accountsError && (
          <p className="text-sm" style={{ color: 'var(--c-claret)' }}>{accountsError}</p>
        )}

        {!loadingAccounts && !accountsError && accounts.length === 0 && (
          <p className="text-sm" style={{ color: 'var(--c-ink-3)' }}>
            No ad accounts found on this Meta connection.
          </p>
        )}

        {accounts.length > 0 && (
          <ul className="space-y-2">
            {accounts.map((account) => {
              const isSelectingThisAccount = selectingAccountId === account.id;

              return (
                <li
                  key={account.id}
                  className="flex items-center justify-between gap-4 px-4 py-3"
                  style={{
                    borderRadius: 'var(--r-lg)',
                    border: '1px solid var(--c-line)',
                    backgroundColor: 'var(--c-card)',
                    boxShadow: 'var(--sh-xs)',
                  }}
                >
                  <div className="space-y-0.5">
                    <p className="text-sm font-medium" style={{ color: 'var(--c-ink)' }}>{account.name}</p>
                    <p className="text-xs" style={{ color: 'var(--c-ink-3)' }}>
                      {account.currency} · {account.timezoneName}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSelectAccount(account.id, account.name)}
                    disabled={isPendingSelect || Boolean(selectingAccountId)}
                    className="min-h-11 shrink-0 rounded-full px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
                    style={{ backgroundColor: 'var(--c-orange)', color: 'white' }}
                  >
                    {isSelectingThisAccount ? "Selecting..." : "Select"}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          {stoppedButton}
          {connectButton("Reconnect")}
          {disconnectButton}
        </div>
      </div>
    );
  }

  // Not connected: show the connect button
  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      {confirmDialog}
      {stoppedButton}
      {connectButton("Connect Meta Ads")}
    </div>
  );
}
