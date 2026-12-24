"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { useToast } from "@/components/providers/toast-provider";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  cancelTeamInvitation,
  inviteTeamMember,
  removeTeamMember,
  resendTeamInvite,
  setTeamMemberRole,
  type TeamMember,
} from "@/app/(app)/settings/team-actions";
import type { BrandRole } from "@/lib/auth/types";
import type { SentInvitation } from "@/lib/team/invitations";
import { formatUkLongDate } from "@/lib/utils/date";

interface TeamSectionProps {
  members: TeamMember[];
  /**
   * Open invitations waiting to be accepted (each holds a seat); null when they
   * could not be loaded. Owners only: members are never sent them.
   */
  invitations: SentInvitation[] | null;
  canManage: boolean;
}

const ROLE_LABELS: Record<BrandRole, string> = { owner: "Owner", member: "Member" };

/**
 * Team list for the active brand. Owners invite, remove and change roles, and
 * cancel invitations not yet accepted; members see the lists only. The server
 * actions re-check ownership.
 */
export function TeamSection({ members, invitations, canManage }: TeamSectionProps) {
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<BrandRole>("member");
  const { confirm, confirmDialog } = useConfirm();

  function run(action: () => Promise<{ success?: boolean; error?: string }>, done: string, onSuccess?: () => void) {
    startTransition(async () => {
      const result = await action();
      if (result.success) {
        toast.success(done);
        onSuccess?.();
        router.refresh();
      } else {
        toast.error("That didn't work", { description: result.error ?? "Please try again." });
      }
    });
  }

  async function changeRole(member: TeamMember) {
    const next: BrandRole = member.role === "owner" ? "member" : "owner";
    // Taking rights away is asked about; giving them is not.
    if (next === "member") {
      const confirmed = await confirm(
        member.isYou
          ? {
              title: "Stop being an owner?",
              description:
                "You will lose owner rights for this brand: you will no longer be able to invite or remove people, change roles or use anything else only an owner can. Only another owner can give them back.",
              confirmLabel: "Make me a member",
            }
          : {
              title: `Make ${member.email ?? "this person"} a member?`,
              description: "They will keep their access to this brand but lose owner rights.",
              confirmLabel: "Make member",
            },
      );
      if (!confirmed) return;
    }
    run(() => setTeamMemberRole(member.userId, next), `Now ${ROLE_LABELS[next].toLowerCase()}`);
  }

  async function remove(member: TeamMember) {
    const confirmed = await confirm(
      member.isYou
        ? {
            title: "Remove yourself from this brand?",
            description:
              "You will lose access to this brand straight away, including its posts and settings. Only an owner can invite you back.",
            confirmLabel: "Remove me",
          }
        : {
            title: `Remove ${member.email ?? "this person"}?`,
            description: "They will lose access to this brand straight away. You can invite them again.",
            confirmLabel: "Remove",
          },
    );
    if (!confirmed) return;
    run(() => removeTeamMember(member.userId), "Removed from the brand");
  }

  async function cancelInvitation(invitation: SentInvitation) {
    const confirmed = await confirm({
      title: `Cancel the invitation for ${invitation.email ?? "this person"}?`,
      description: "The link in their email will stop working. You can invite them again.",
      confirmLabel: "Cancel invitation",
    });
    if (!confirmed) return;
    run(() => cancelTeamInvitation(invitation.id), "Invitation cancelled");
  }

  return (
    <div className="space-y-4">
      <ul className="divide-y rounded-[var(--r-xl)] border" style={{ borderColor: "var(--c-line)" }}>
        {members.map((member) => (
          <li key={member.userId} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium" style={{ color: "var(--c-ink)" }}>
                {member.email ?? "Unknown email"}
                {member.isYou ? " (you)" : ""}
              </p>
              <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>
                {ROLE_LABELS[member.role]}
                {member.signedIn === false ? ". Invite not accepted" : ""}
                {canManage && member.signedIn === null ? ". Could not check whether they have signed in" : ""}
              </p>
            </div>
            {canManage ? (
              <div className="flex flex-wrap gap-2">
                {member.signedIn === false ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="max-md:min-h-11"
                    disabled={isPending}
                    onClick={() => run(() => resendTeamInvite(member.userId), "Invite sent again")}
                  >
                    Send again
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="max-md:min-h-11"
                  disabled={isPending}
                  onClick={() => void changeRole(member)}
                >
                  {member.role === "owner" ? "Make member" : "Make owner"}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="max-md:min-h-11"
                  disabled={isPending}
                  onClick={() => void remove(member)}
                >
                  Remove
                </Button>
              </div>
            ) : null}
          </li>
        ))}
        {members.length === 0 ? (
          <li className="p-3 text-sm" style={{ color: "var(--c-ink-3)" }}>
            No one else has access yet.
          </li>
        ) : null}
      </ul>

      {!canManage ? null : invitations === null ? (
        <p className="text-sm" role="alert" style={{ color: "var(--c-claret)" }}>
          Invitations waiting to be accepted could not be loaded. Reload the page to try again.
        </p>
      ) : invitations.length > 0 ? (
        <div className="space-y-2">
          <p className="text-sm font-medium" style={{ color: "var(--c-ink)" }}>
            Waiting to accept
          </p>
          <ul className="divide-y rounded-[var(--r-xl)] border" style={{ borderColor: "var(--c-line)" }}>
            {invitations.map((invitation) => (
              <li key={invitation.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium" style={{ color: "var(--c-ink)" }}>
                    {invitation.email ?? "Unknown email"}
                  </p>
                  <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>
                    Invited as {ROLE_LABELS[invitation.role].toLowerCase()}. Expires {formatUkLongDate(invitation.expiresAt)}.
                  </p>
                </div>
                {canManage ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="max-md:min-h-11"
                    disabled={isPending}
                    onClick={() => void cancelInvitation(invitation)}
                  >
                    Cancel invitation
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {canManage ? (
        <form
          className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            run(() => inviteTeamMember({ email, role }), "Invite sent", () => setEmail(""));
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="team-invite-email">Invite someone</Label>
            <Input
              id="team-invite-email"
              type="email"
              required
              placeholder="name@yourvenue.co.uk"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="team-invite-role">Role</Label>
            <select
              id="team-invite-role"
              className="h-10 rounded-[var(--r-xl)] border px-3 text-sm max-md:h-11 max-md:text-base"
              style={{ borderColor: "var(--c-line)", backgroundColor: "var(--c-card)", color: "var(--c-ink)" }}
              value={role}
              onChange={(event) => setRole(event.target.value as BrandRole)}
            >
              <option value="member">Member</option>
              <option value="owner">Owner</option>
            </select>
          </div>
          <Button type="submit" variant="primary" disabled={isPending || !email}>
            {isPending ? "Sending..." : "Send invite"}
          </Button>
        </form>
      ) : (
        <p className="text-sm" style={{ color: "var(--c-ink-3)" }}>
          Only an owner can invite or remove people.
        </p>
      )}
      {confirmDialog}
    </div>
  );
}
