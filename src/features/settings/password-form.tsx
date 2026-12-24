"use client";

import Link from "next/link";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { changePassword } from "@/lib/auth/actions";

const FIELDS = [
  { name: "current", label: "Current password", autoComplete: "current-password", minLength: 1 },
  { name: "password", label: "New password (at least 12 characters)", autoComplete: "new-password", minLength: 12 },
  { name: "confirm", label: "New password again", autoComplete: "new-password", minLength: 12 },
] as const;

/** Change your own password without signing out first. */
export function PasswordForm() {
  const [isPending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ error?: string; ok?: string }>({});

  return (
    <form
      className="max-w-sm space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        setMessage({});
        startTransition(async () => {
          try {
            const result = await changePassword(data);
            if (!result.success) {
              setMessage({ error: result.error ?? "Could not change your password. Please try again." });
              return;
            }
            form.reset();
            setMessage({ ok: "Password changed. Any other device has been signed out." });
          } catch {
            setMessage({ error: "Could not change your password. Please try again." });
          }
        });
      }}
    >
      {FIELDS.map((field) => (
        <div key={field.name} className="space-y-1.5">
          <Label htmlFor={`change-${field.name}`}>{field.label}</Label>
          <Input
            id={`change-${field.name}`}
            name={field.name}
            type="password"
            required
            minLength={field.minLength}
            maxLength={72}
            autoComplete={field.autoComplete}
            className="max-md:h-11 max-md:text-base"
          />
        </div>
      ))}
      <Button type="submit" variant="secondary" disabled={isPending} className="max-md:min-h-11">
        {isPending ? "Saving..." : "Change password"}
      </Button>
      <p className="text-sm" style={{ color: "var(--c-ink)" }}>
        Do not know your current password?{" "}
        <Link href="/forgot-password" className="inline-flex min-h-11 items-center underline">
          Get a reset link
        </Link>
      </p>
      {message.error ? (
        <p role="alert" className="text-sm" style={{ color: "var(--c-claret)" }}>
          {message.error}
        </p>
      ) : null}
      {message.ok ? (
        <p role="status" className="text-sm" style={{ color: "var(--c-ink)" }}>
          {message.ok}
        </p>
      ) : null}
    </form>
  );
}
