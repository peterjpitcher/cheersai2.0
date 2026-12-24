'use client';

import { useRouter } from 'next/navigation';

import { useAction } from '@/hooks/use-action';
import { useState } from 'react';

import type { AdminBrand, AdminUser } from '@/lib/admin/data';
import {
  assignMembership,
  clearBookingIngestKey,
  createBrand,
  generateBookingIngestKey,
  inviteUser,
  offboardBrandAction,
  purgeBrandAction,
  resyncBrandFromStripe,
  revokeMembership,
  sendPasswordLink,
  setBillingOverride,
  setBrandFeature,
  setSuperAdmin,
} from '@/app/(app)/admin/actions';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { formatUkLongDate } from '@/lib/utils/date';
import { SignupsCardLoader } from '@/features/admin/signups-card-loader';
import { FEATURE_LABELS, type BrandFeature } from '@/lib/auth/brand-features';
import type { BrandRole } from '@/lib/auth/types';
import { requestExportDownload, saveDownload } from '@/lib/export/download-request';

/** Admin, Offboarding, Export data: a streamed download (src/app/api/admin/brand-export/route.ts). */
const ADMIN_EXPORT_PATH = '/api/admin/brand-export';
const ADMIN_EXPORT_MESSAGES = {
  failed: 'The export failed. Try again.',
  signedOut: 'You are not signed in any more. Refresh the page, sign in and try again.',
} as const;

const CARD = 'rounded-lg border p-4';
const CARD_STYLE = { borderColor: 'var(--c-line)' } as const;
const INPUT =
  'w-full rounded border px-2 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const BTN =
  'rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** A call that throws redraws nothing, and may have done part of its work. */
function useAdminAction() {
  const router = useRouter();
  const action = useAction();
  const run = (task: () => Promise<void>) =>
    action.run(() =>
      task().catch((error: unknown) => {
        router.refresh();
        throw error;
      }),
    );
  return { pending: action.pending, run };
}

function Feedback({ error, ok }: { error?: string; ok?: string }) {
  if (error) return <p className="mt-2 text-sm" style={{ color: 'var(--c-danger, #b91c1c)' }}>{error}</p>;
  if (ok) return <p className="mt-2 text-sm" style={{ color: 'var(--c-orange)' }}>{ok}</p>;
  return null;
}

function RoleSelect({ value, onChange, label }: { value: BrandRole; onChange: (role: BrandRole) => void; label: string }) {
  return (
    <label className="mt-2 flex items-center gap-2 text-sm" style={{ color: 'var(--c-ink)' }}>
      {label}
      <select
        className="min-h-11 rounded border px-2 text-base md:min-h-8 md:text-sm"
        style={CARD_STYLE}
        value={value}
        onChange={(e) => onChange(e.target.value === 'owner' ? 'owner' : 'member')}
      >
        <option value="member">Member</option>
        <option value="owner">Owner</option>
      </select>
    </label>
  );
}

function CreateBrandForm() {
  const router = useRouter();
  const { pending: isPending, run: start } = useAdminAction();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>({});

  return (
    <div className={CARD} style={CARD_STYLE}>
      <h2 className="mb-3 text-sm font-semibold" style={{ color: 'var(--c-ink)' }}>Create brand</h2>
      <div className="grid gap-2 sm:grid-cols-2">
        <input className={INPUT} style={CARD_STYLE} aria-label="Brand name" placeholder="Brand name" value={name} onChange={(e) => setName(e.target.value)} />
        <input className={INPUT} style={CARD_STYLE} aria-label="Contact email" placeholder="Contact email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <button
        type="button"
        disabled={isPending}
        className={`${BTN} mt-3 text-white`}
        style={{ background: 'var(--c-orange)' }}
        onClick={() =>
          start(async () => {
            setMsg({});
            const r = await createBrand({ name, email });
            if (r.success) {
              setName(''); setEmail('');
              setMsg({ ok: 'Brand created.' });
            } else {
        setMsg({ error: r.error });
        router.refresh();
      }
          })
        }
      >
        {isPending ? 'Creating…' : 'Create brand'}
      </button>
      <Feedback {...msg} />
    </div>
  );
}

function InviteForm({ brands }: { brands: AdminBrand[] }) {
  const router = useRouter();
  const { pending: isPending, run: start } = useAdminAction();
  const [email, setEmail] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [role, setRole] = useState<BrandRole>('member');
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>({});

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  return (
    <div className={CARD} style={CARD_STYLE}>
      <h2 className="mb-3 text-sm font-semibold" style={{ color: 'var(--c-ink)' }}>Invite new user</h2>
      <input className={INPUT} style={CARD_STYLE} aria-label="Email address" placeholder="Email address" value={email} onChange={(e) => setEmail(e.target.value)} />
      <fieldset className="mt-2">
        <legend className="mb-1 text-xs" style={{ color: 'var(--c-ink-3)' }}>Grant access to</legend>
        <div className="flex flex-wrap gap-2">
          {brands.filter((b) => !b.archivedAt).map((b) => (
            <label key={b.accountId} className="flex items-center gap-1 text-sm" style={{ color: 'var(--c-ink)' }}>
              <input type="checkbox" checked={selected.has(b.accountId)} onChange={() => toggle(b.accountId)} />
              {b.name ?? 'Brand'}
            </label>
          ))}
        </div>
      </fieldset>
      <RoleSelect value={role} onChange={setRole} label="Join as" />
      <button
        type="button"
        disabled={isPending}
        className={`${BTN} mt-3 text-white`}
        style={{ background: 'var(--c-orange)' }}
        onClick={() =>
          start(async () => {
            setMsg({});
            const r = await inviteUser({ email, accountIds: [...selected], role });
            if (r.success) {
              setEmail(''); setSelected(new Set()); setRole('member');
              setMsg({ ok: r.notice ? `Invite sent. ${r.notice}` : 'Invite sent.' });
            } else {
        setMsg({ error: r.error });
        router.refresh();
      }
          })
        }
      >
        {isPending ? 'Inviting…' : 'Send invite'}
      </button>
      <Feedback {...msg} />
    </div>
  );
}

const BILLING_STATE_LABELS: Record<string, string> = {
  comped: 'Free',
  active: 'Paying',
  trialing: 'Trial',
  past_due_grace: 'Payment late (grace)',
  lapsed: 'Lapsed',
  incomplete: 'Not set up',
  suspended: 'Suspended',
  archived: 'Archived',
};

function BillingCard({ brands }: { brands: AdminBrand[] }) {
  const router = useRouter();
  const { pending: isPending, run: start } = useAdminAction();
  const { confirm, confirmDialog } = useConfirm();
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>({});
  const active = brands.filter((b) => !b.archivedAt);

  async function change(brand: AdminBrand, value: string) {
    const override = value === 'comped' || value === 'suspended' ? value : null;
    if (override === 'suspended') {
      const agreed = await confirm({
        title: `Suspend ${brand.name ?? 'this brand'}?`,
        description: 'Its posts will be held while billing enforcement is on.',
        confirmLabel: 'Suspend',
      });
      if (!agreed) return;
    }
    start(async () => {
      setMsg({});
      const r = await setBillingOverride(brand.accountId, override);
      if (r.success) {
        const releasedNote = r.released ? ` ${r.released} held post(s) released${r.stillHeld ? `, ${r.stillHeld} overdue still held for review` : ''}.` : '';
        const stripeNote = r.notice ? ` ${r.notice}` : '';
        setMsg({ ok: `Billing for ${brand.name ?? 'brand'} updated.${releasedNote}${stripeNote}` });
      } else {
        setMsg({ error: r.error });
        router.refresh();
      }
    });
  }

  function resync(brand: AdminBrand) {
    start(async () => {
      setMsg({});
      const r = await resyncBrandFromStripe(brand.accountId);
      if (r.success) {
        const releasedNote = r.released ? ` ${r.released} held post(s) released.` : '';
        setMsg({ ok: `${brand.name ?? 'Brand'}: ${r.message ?? 'Re-synced.'}${releasedNote}` });
      } else {
        setMsg({ error: r.error });
        router.refresh();
      }
    });
  }

  return (
    <div className={CARD} style={CARD_STYLE}>
      <h2 className='mb-1 text-sm font-semibold' style={{ color: 'var(--c-ink)' }}>Billing</h2>
      <p className='mb-3 text-xs' style={{ color: 'var(--c-ink-3)' }}>
        Stripe decides unless a brand is set to Free or Suspended here. Held posts only happen while billing enforcement is on.
        Re-sync reads the brand&apos;s subscription from Stripe now (the same check the webhook runs).
      </p>
      <div className='overflow-x-auto'>
        <table className='w-full text-left'>
          <thead>
            <tr className='text-xs' style={{ color: 'var(--c-ink-3)' }}>
              <th className='py-1 pr-3 font-medium'>Brand</th>
              <th className='py-1 pr-3 font-medium'>State</th>
              <th className='py-1 pr-3 font-medium'>Plan</th>
              <th className='py-1 pr-3 font-medium'>Held posts</th>
              <th className='py-1 pr-3 font-medium'>Billing</th>
              <th className='py-1 pr-3 font-medium'>Stripe</th>
            </tr>
          </thead>
          <tbody>
            {active.map((b) => (
              <tr key={b.accountId} className='border-t' style={{ borderTopColor: 'var(--c-line)' }}>
                <td className='py-2 pr-3 text-sm' style={{ color: 'var(--c-ink)' }}>{b.name ?? 'Brand'}</td>
                <td className='py-2 pr-3 text-sm' style={{ color: 'var(--c-ink)' }}>{BILLING_STATE_LABELS[b.billing.state] ?? b.billing.state}</td>
                <td className='py-2 pr-3 text-xs' style={{ color: 'var(--c-ink-2)' }}>
                  {b.billing.subscription
                    ? `${b.billing.subscription.plan}, ${b.billing.subscription.status}${b.billing.subscription.currentPeriodEnd ? `, ${b.billing.subscription.cancelAtPeriodEnd ? 'ends' : 'renews'} ${formatUkLongDate(b.billing.subscription.currentPeriodEnd ?? '')}` : ''}`
                    : 'No subscription'}
                </td>
                <td className='py-2 pr-3 text-sm' style={{ color: 'var(--c-ink)' }}>{b.billing.heldPosts}</td>
                <td className='py-2 pr-3'>
                  <select
                    className={INPUT}
                    style={CARD_STYLE}
                    value={b.billing.override ?? 'stripe'}
                    disabled={isPending}
                    onChange={(e) => change(b, e.target.value)}
                    aria-label={`Billing for ${b.name ?? 'brand'}`}
                  >
                    <option value='stripe'>Stripe decides</option>
                    <option value='comped'>Free</option>
                    <option value='suspended'>Suspended</option>
                  </select>
                </td>
                <td className='py-2 pr-3'>
                  <button
                    type='button'
                    disabled={isPending}
                    className={`${BTN} border`}
                    style={{ ...CARD_STYLE, color: 'var(--c-ink)' }}
                    onClick={() => resync(b)}
                  >
                    Re-sync from Stripe
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Feedback {...msg} />
      {confirmDialog}
    </div>
  );
}

function OffboardingCard({ brands }: { brands: AdminBrand[] }) {
  const router = useRouter();
  const { pending: isPending, run: start } = useAdminAction();
  const { confirm, confirmDialog } = useConfirm();
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>({});
  const [accountId, setAccountId] = useState('');
  const [typedName, setTypedName] = useState('');
  const brand = brands.find((b) => b.accountId === accountId) ?? null;
  const purgeDue = brand?.purgeDue === true;

  function exportData() {
    if (!brand) return;
    start(async () => {
      setMsg({});
      const r = await requestExportDownload(ADMIN_EXPORT_PATH, brand.accountId, ADMIN_EXPORT_MESSAGES);
      if (r.ok) {
        saveDownload(r.blob, r.fileName);
        setMsg({ ok: `Export for ${brand.name ?? 'brand'} downloaded.` });
      } else {
        setMsg({ error: r.error });
        router.refresh();
      }
    });
  }

  function offboard() {
    if (!brand) return;
    start(async () => {
      setMsg({});
      const r = await offboardBrandAction(brand.accountId, typedName);
      if (r.success) {
        setTypedName('');
        setMsg({ ok: `${brand.name ?? 'Brand'} offboarded. Its data can be deleted after ${formatUkLongDate(r.purgeAfter ?? '')}.` });
      } else {
        setMsg({ error: r.error });
        router.refresh();
      }
    });
  }

  async function purge() {
    if (!brand) return;
    const agreed = await confirm({
      title: `Permanently delete all data for ${brand.name ?? 'this brand'}?`,
      description: 'This cannot be undone.',
      confirmLabel: 'Delete data',
    });
    if (!agreed) return;
    start(async () => {
      setMsg({});
      const r = await purgeBrandAction(brand.accountId, typedName);
      if (r.success) {
        setTypedName('');
        setAccountId('');
        const done = `Deleted: ${r.filesDeleted ?? 0} files and ${r.loginsDeleted ?? 0} login(s).`;
        const stuck = r.loginsNotDeleted ?? [];
        setMsg(
          stuck.length
            ? {
                error: `${done} ${stuck.length} login(s) could not be deleted (see the offboarding runbook): ${stuck
                  .map((login) => `${login.userId} (${login.reason})`)
                  .join(', ')}`,
              }
            : { ok: done },
        );
      } else {
        setMsg({ error: r.error });
        router.refresh();
      }
    });
  }

  return (
    // id: the daily purge reminder email links straight to this card (/admin#offboarding).
    <div id="offboarding" className={CARD} style={CARD_STYLE}>
      <h2 className="mb-1 text-sm font-semibold" style={{ color: 'var(--c-ink)' }}>Offboarding</h2>
      <p className="mb-3 text-xs" style={{ color: 'var(--c-ink-3)' }}>
        Follow docs/runbooks/customer-offboarding.md. Offboarding stops posts, deletes tokens and hides the brand; its data can be deleted 30 days later.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <select className={INPUT} style={CARD_STYLE} value={accountId} onChange={(e) => { setAccountId(e.target.value); setTypedName(''); setMsg({}); }} aria-label="Brand to offboard">
          <option value="">Choose a brand…</option>
          {brands.map((b) => (
            <option key={b.accountId} value={b.accountId}>
              {(b.name ?? 'Brand') + (b.offboardedAt ? ` (offboarded, delete after ${formatUkLongDate(b.purgeAfter ?? '')})` : '')}
            </option>
          ))}
        </select>
        <input
          className={INPUT}
          style={CARD_STYLE}
          placeholder="Type the brand name to confirm"
          value={typedName}
          onChange={(e) => setTypedName(e.target.value)}
          disabled={!brand}
          aria-label="Type the brand name to confirm"
        />
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={isPending || !brand} className={`${BTN} border`} style={CARD_STYLE} onClick={exportData}>
          Export data
        </button>
        <button
          type="button"
          disabled={isPending || !brand || Boolean(brand.offboardedAt) || !typedName}
          className={`${BTN} text-white`}
          style={{ background: 'var(--c-orange)' }}
          onClick={offboard}
        >
          Offboard
        </button>
        <button
          type="button"
          disabled={isPending || !brand || !purgeDue || !typedName}
          className={`${BTN} text-white`}
          style={{ background: 'var(--c-danger, #b91c1c)' }}
          onClick={purge}
        >
          Delete data
        </button>
      </div>
      <Feedback {...msg} />
      {confirmDialog}
    </div>
  );
}

function BrandFeaturesCard({ brands }: { brands: AdminBrand[] }) {
  const router = useRouter();
  const { pending: isPending, run: start } = useAdminAction();
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>({});
  const active = brands.filter((b) => !b.archivedAt);
  const features = Object.keys(FEATURE_LABELS) as BrandFeature[];

  function toggle(brand: AdminBrand, feature: BrandFeature) {
    const enabled = !brand.features[feature];
    start(async () => {
      setMsg({});
      const r = await setBrandFeature(brand.accountId, feature, enabled);
      if (r.success) {
        setMsg({ ok: `${FEATURE_LABELS[feature]} ${enabled ? 'on' : 'off'} for ${brand.name ?? 'brand'}.` });
      } else {
        setMsg({ error: r.error });
        router.refresh();
      }
    });
  }

  return (
    <div className={CARD} style={CARD_STYLE}>
      <h2 className='mb-1 text-sm font-semibold' style={{ color: 'var(--c-ink)' }}>Brand features</h2>
      <p className='mb-3 text-xs' style={{ color: 'var(--c-ink-3)' }}>
        Paid ads, tournaments, the management app import, Google posting, LinkedIn and Pinterest are off for new brands. Switch them on per brand. Google posting is for your own profiles only. LinkedIn and Pinterest let a brand connect and post there.
      </p>
      <div className='overflow-x-auto'>
        <table className='w-full text-left'>
          <thead>
            <tr className='text-xs' style={{ color: 'var(--c-ink-3)' }}>
              <th className='py-1 pr-3 font-medium'>Brand</th>
              {features.map((f) => (
                <th key={f} className='py-1 pr-3 font-medium'>{FEATURE_LABELS[f]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {active.map((b) => (
              <tr key={b.accountId} className='border-t' style={{ borderTopColor: 'var(--c-line)' }}>
                <td className='py-2 pr-3 text-sm' style={{ color: 'var(--c-ink)' }}>{b.name ?? 'Brand'}</td>
                {features.map((f) => (
                  <td key={f} className='py-2 pr-3'>
                    <input
                      type='checkbox'
                      checked={b.features[f]}
                      disabled={isPending}
                      onChange={() => toggle(b, f)}
                      aria-label={`${FEATURE_LABELS[f]} for ${b.name ?? 'brand'}`}
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Feedback {...msg} />
    </div>
  );
}

function BookingKeysCard({ brands, ingestEndpoint }: { brands: AdminBrand[]; ingestEndpoint: string }) {
  const router = useRouter();
  const { pending: isPending, run: start } = useAdminAction();
  const { confirm, confirmDialog } = useConfirm();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{ accountId: string; key: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>({});

  const active = brands.filter((b) => !b.archivedAt);

  async function generate(accountId: string, isRotate: boolean) {
    if (isRotate) {
      const agreed = await confirm({
        title: 'Rotate the key?',
        description: 'The current key stops working immediately, until the brand updates their booking site.',
        confirmLabel: 'Rotate key',
      });
      if (!agreed) return;
    }
    setBusyId(accountId);
    start(async () => {
      setMsg({});
      const r = await generateBookingIngestKey(accountId);
      setBusyId(null);
      if (r.success && r.key) {
        setRevealed({ accountId, key: r.key });
        setCopied(false);
      } else {
        setMsg({ error: r.error ?? 'Could not generate key.' });
        router.refresh();
      }
    });
  }

  async function disable(accountId: string) {
    const agreed = await confirm({
      title: 'Disable booking ingestion for this brand?',
      description: 'Incoming bookings will be rejected until you generate a new key.',
      confirmLabel: 'Disable',
    });
    if (!agreed) return;
    setBusyId(accountId);
    start(async () => {
      setMsg({});
      const r = await clearBookingIngestKey(accountId);
      setBusyId(null);
      if (r.success) {
        if (revealed?.accountId === accountId) setRevealed(null);
        setMsg({ ok: 'Booking ingestion disabled.' });
      } else {
        setMsg({ error: r.error ?? 'Could not disable.' });
        router.refresh();
      }
    });
  }

  async function copyKey(key: string) {
    try {
      await navigator.clipboard.writeText(key);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className={CARD} style={CARD_STYLE}>
      <h2 className="mb-1 text-sm font-semibold" style={{ color: 'var(--c-ink)' }}>Booking-conversion keys</h2>
      <p className="mb-3 text-xs" style={{ color: 'var(--c-ink-3)' }}>
        Generate a key so a brand&rsquo;s booking site can send conversions. The site sends it as{' '}
        <code>Authorization: Bearer &lt;key&gt;</code> to <code>{ingestEndpoint}</code>.
      </p>

      {revealed && (
        <div className="mb-3 rounded-md border p-3" style={{ borderColor: 'var(--c-orange)', background: 'var(--c-paper-2)' }}>
          <p className="text-xs font-medium" style={{ color: 'var(--c-ink)' }}>
            New key for {active.find((b) => b.accountId === revealed.accountId)?.name ?? 'brand'}{' '}— copy it now, it won&rsquo;t be shown again.
          </p>
          <div className="mt-2 flex items-center gap-2">
            <code className="flex-1 overflow-x-auto rounded border px-2 py-1 text-xs" style={CARD_STYLE}>{revealed.key}</code>
            <button type="button" className={`${BTN} border`} style={CARD_STYLE} onClick={() => copyKey(revealed.key)}>
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button type="button" className={`${BTN} border`} style={CARD_STYLE} onClick={() => setRevealed(null)} aria-label="Dismiss key">
              Done
            </button>
          </div>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr className="text-xs" style={{ color: 'var(--c-ink-3)' }}>
              <th scope="col" className="py-1 pr-3 font-medium">Brand</th>
              <th scope="col" className="py-1 pr-3 font-medium">Booking ingestion</th>
              <th scope="col" className="py-1 font-medium">Key</th>
            </tr>
          </thead>
          <tbody>
            {active.map((b) => (
              <tr key={b.accountId} className="border-t" style={{ borderTopColor: 'var(--c-line)' }}>
                <td className="py-2 pr-3 text-sm" style={{ color: 'var(--c-ink)' }}>{b.name ?? 'Brand'}</td>
                <td className="py-2 pr-3 text-xs" style={{ color: b.bookingIngestConfigured ? 'var(--c-ink)' : 'var(--c-ink-3)' }}>
                  {b.bookingIngestConfigured ? 'Configured' : 'Not set'}
                </td>
                <td className="py-2">
                  <div className="flex gap-1">
                    <button
                      type="button"
                      disabled={isPending && busyId === b.accountId}
                      className={`${BTN} border`}
                      style={CARD_STYLE}
                      onClick={() => generate(b.accountId, b.bookingIngestConfigured)}
                    >
                      {b.bookingIngestConfigured ? 'Rotate key' : 'Generate key'}
                    </button>
                    {b.bookingIngestConfigured && (
                      <button
                        type="button"
                        disabled={isPending && busyId === b.accountId}
                        className={`${BTN} border`}
                        style={CARD_STYLE}
                        onClick={() => disable(b.accountId)}
                      >
                        Disable
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
            {active.length === 0 && (
              <tr><td colSpan={3} className="py-3 text-sm" style={{ color: 'var(--c-ink-3)' }}>No active brands.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      <Feedback {...msg} />
      {confirmDialog}
    </div>
  );
}

function UserRow({ user, brands }: { user: AdminUser; brands: AdminBrand[] }) {
  const router = useRouter();
  const { pending: isPending, run: start } = useAdminAction();
  const [assignTo, setAssignTo] = useState('');
  const [linkMsg, setLinkMsg] = useState<{ error?: string; ok?: string }>({});
  const [role, setRole] = useState<BrandRole>('member');
  const { confirm, confirmDialog } = useConfirm();
  const who = user.email ?? 'this person';
  const brandName = (id: string) => brands.find((b) => b.accountId === id)?.name ?? id;
  const unassigned = brands.filter((b) => !b.archivedAt && !user.brandIds.includes(b.accountId));

  function run(fn: () => Promise<{ success?: boolean; error?: string; notice?: string }>) {
    start(async () => {
      setLinkMsg({});
      const r = await fn();
      if (r.success) {
        if (r.notice) setLinkMsg({ ok: r.notice });
      } else {
        setLinkMsg({ error: r.error ?? 'That change could not be saved. Please try again.' });
        router.refresh();
      }
    });
  }

  async function grant(accountId: string) {
    const confirmed = await confirm({
      title: `Give ${who} access to ${brandName(accountId)}?`,
      description:
        role === 'owner'
          ? 'As an owner they can manage billing, people and connections, and export the data.'
          : 'As a member they can create and schedule posts.',
      confirmLabel: role === 'owner' ? 'Add as owner' : 'Add as member',
    });
    if (!confirmed) return;
    run(() => assignMembership(user.userId, accountId, role));
    setAssignTo('');
    setRole('member');
  }

  async function revoke(accountId: string) {
    const confirmed = await confirm({
      title: `Remove ${who} from ${brandName(accountId)}?`,
      description: 'They lose access to this brand straight away.',
      confirmLabel: 'Remove access',
    });
    if (confirmed) run(() => revokeMembership(user.userId, accountId));
  }

  async function toggleAdmin() {
    const confirmed = await confirm(
      user.isSuperAdmin
        ? { title: `Remove admin from ${who}?`, description: 'They will only see the brands they belong to.', confirmLabel: 'Remove admin rights' }
        : { title: `Make ${who} an admin?`, description: 'An admin can see and change every brand, including billing and people.', confirmLabel: 'Give admin rights' },
    );
    if (confirmed) run(() => setSuperAdmin(user.userId, !user.isSuperAdmin));
  }

  return (
    <tr style={{ borderTopColor: 'var(--c-line)' }} className="border-t align-top">
      <td className="py-2 pr-3 text-sm" style={{ color: 'var(--c-ink)' }}>
        {user.email ?? user.userId}
        {user.isSuperAdmin && (
          <span className="ml-2 rounded px-1.5 py-0.5 text-xs" style={{ background: 'var(--c-paper-2)', color: 'var(--c-ink-2)' }}>admin</span>
        )}
        <div className="mt-1">
          <button
            type="button"
            disabled={isPending}
            className="text-xs underline-offset-4 hover:underline disabled:opacity-60"
            style={{ color: 'var(--c-ink-3)' }}
            onClick={() =>
              start(async () => {
                setLinkMsg({});
                const r = await sendPasswordLink(user.userId);
                setLinkMsg(r.success ? { ok: 'Password link sent.' } : { error: r.error });
              })
            }
          >
            Send password link
          </button>
          <Feedback {...linkMsg} />
        </div>
      </td>
      <td className="py-2 pr-3">
        <div className="flex flex-wrap gap-1">
          {user.brandIds.map((id) => (
            <button
              key={id}
              type="button"
              disabled={isPending}
              className="min-h-11 rounded-full border px-2 py-0.5 text-xs md:min-h-0"
              style={CARD_STYLE}
              title="Revoke access"
              onClick={() => void revoke(id)}
            >
              {brandName(id)} ({user.roles?.[id] ?? 'member'}) ✕
            </button>
          ))}
          {user.brandIds.length === 0 && <span className="text-xs" style={{ color: 'var(--c-ink-3)' }}>none</span>}
        </div>
      </td>
      <td className="py-2 pr-3">
        {unassigned.length > 0 && (
          <div className="flex gap-1">
            <select className={INPUT} style={CARD_STYLE} value={assignTo} onChange={(e) => setAssignTo(e.target.value)} aria-label="Grant brand access">
              <option value="">Add brand…</option>
              {unassigned.map((b) => (
                <option key={b.accountId} value={b.accountId}>{b.name ?? 'Brand'}</option>
              ))}
            </select>
            <button
              type="button"
              disabled={isPending || !assignTo}
              className={`${BTN} border`}
              style={CARD_STYLE}
              onClick={() => { if (assignTo) void grant(assignTo); }}
            >
              Add
            </button>
            <RoleSelect value={role} onChange={setRole} label="as" />
          </div>
        )}
      </td>
      <td className="py-2">
        <button
          type="button"
          disabled={isPending}
          className={`${BTN} border`}
          style={CARD_STYLE}
          onClick={() => void toggleAdmin()}
        >
          {user.isSuperAdmin ? 'Remove admin' : 'Make admin'}
        </button>
        {confirmDialog}
      </td>
    </tr>
  );
}

export function AdminClient({
  brands,
  users,
  ingestEndpoint,
}: {
  brands: AdminBrand[];
  users: AdminUser[];
  ingestEndpoint: string;
}) {
  return (
    <div className="space-y-6">
      <div className="grid gap-4 lg:grid-cols-2">
        <CreateBrandForm />
        <InviteForm brands={brands} />
      </div>

      <BillingCard brands={brands} />
      {/* Fetches its own data after the page loads, so an admin action's refresh never waits for it. */}
      <SignupsCardLoader />
      <BrandFeaturesCard brands={brands} />
      <OffboardingCard brands={brands} />
      <BookingKeysCard brands={brands} ingestEndpoint={ingestEndpoint} />

      <div className={CARD} style={CARD_STYLE}>
        <h2 className="mb-3 text-sm font-semibold" style={{ color: 'var(--c-ink)' }}>Users &amp; access</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="text-xs" style={{ color: 'var(--c-ink-3)' }}>
                <th scope="col" className="py-1 pr-3 font-medium">User</th>
                <th scope="col" className="py-1 pr-3 font-medium">Brands</th>
                <th scope="col" className="py-1 pr-3 font-medium">Grant access</th>
                <th scope="col" className="py-1 font-medium">Admin</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <UserRow key={u.userId} user={u} brands={brands} />
              ))}
              {users.length === 0 && (
                <tr><td colSpan={4} className="py-3 text-sm" style={{ color: 'var(--c-ink-3)' }}>No users yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
