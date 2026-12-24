'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition, type FormEvent, type ReactElement } from 'react';

import { chooseLinkedInOrganisation } from '@/app/(app)/connections/linkedin-actions';
import type { LinkedInOrganisationChooserState } from '@/lib/connections/linkedin-messages';

const GENERIC_ERROR = 'We could not finish this. Please start again from the Connections screen.';

/** The company page list. Nothing is selected for the owner. */
export function OrganisationChooser({ state }: { state: LinkedInOrganisationChooserState }): ReactElement {
  const router = useRouter();
  const [selected, setSelected] = useState<string | null>(null);
  // This screen's own result wins over the server state, which reads "used" after a pick.
  const [outcome, setOutcome] = useState<{ done: boolean; error: string | null }>({ done: false, error: null });
  const [isPending, startTransition] = useTransition();

  const message = outcome.error ?? (state.kind === 'unavailable' && !outcome.done ? state.message : null);
  if (message) {
    return (
      <div className="space-y-4">
        <p
          role="alert"
          className="rounded-xl border px-4 py-3 text-sm"
          style={{ borderColor: 'var(--c-claret)', backgroundColor: 'var(--c-claret-soft)', color: 'var(--c-claret)' }}
        >
          {message}
        </p>
        <Link href="/connections" className="inline-flex min-h-11 items-center text-sm font-medium underline" style={{ color: 'var(--c-ink-2)' }}>
          Back to Connections
        </Link>
      </div>
    );
  }
  if (outcome.done || state.kind !== 'choose') {
    return (
      <p role="status" className="text-sm" style={{ color: 'var(--c-ink-2)' }}>
        Connected. Taking you back to Connections…
      </p>
    );
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected || isPending) return;
    startTransition(async () => {
      try {
        const result = await chooseLinkedInOrganisation({ choice: state.token, organisationUrn: selected });
        if (!result?.success) {
          setOutcome({ done: false, error: result?.error ?? GENERIC_ERROR });
          return;
        }
        setOutcome({ done: true, error: null });
        router.replace(`/connections?${new URLSearchParams({ oauth: 'success', provider: 'linkedin' }).toString()}`);
      } catch {
        setOutcome({ done: false, error: GENERIC_ERROR });
      }
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <fieldset className="space-y-3">
        <legend className="mb-2 text-sm font-semibold" style={{ color: 'var(--c-ink)' }}>
          Your company pages
        </legend>
        {state.options.map((option) => (
          <label
            key={option.urn}
            className="flex cursor-pointer items-start gap-3 rounded-xl border p-4"
            style={{ borderColor: selected === option.urn ? 'var(--c-ink)' : 'var(--c-line)', backgroundColor: 'var(--c-card)' }}
          >
            <input
              type="radio"
              name="organisation"
              value={option.urn}
              checked={selected === option.urn}
              disabled={isPending}
              onChange={() => setSelected(option.urn)}
              className="mt-1"
            />
            <span className="break-words text-sm font-semibold" style={{ color: 'var(--c-ink)' }}>
              {option.name}
              {option.connectedNow ? (
                <span className="ml-2 text-xs font-medium" style={{ color: 'var(--c-ink-3)' }}>
                  Connected now
                </span>
              ) : null}
            </span>
          </label>
        ))}
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={!selected || isPending}
          className="rounded-full border px-4 py-2 text-sm font-semibold text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
          style={{ borderColor: 'var(--c-ink)', backgroundColor: 'var(--c-ink)' }}
        >
          {isPending ? 'Connecting…' : 'Connect this page'}
        </button>
        <Link href="/connections" className="inline-flex min-h-11 items-center text-sm font-medium underline" style={{ color: 'var(--c-ink-2)' }}>
          Cancel
        </Link>
      </div>
      <p className="text-xs" style={{ color: 'var(--c-ink-3)' }}>
        This list is ready for 10 minutes after you sign in. Nothing is saved until you choose a page.
      </p>
    </form>
  );
}
