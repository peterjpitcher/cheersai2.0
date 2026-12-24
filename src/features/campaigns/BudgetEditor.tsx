'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

import { useConfirm } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/providers/toast-provider';
import { updateCampaignBudget } from '@/app/(app)/campaigns/[id]/lifecycle-actions';
import { describeSpend, type SpendTerms } from '@/lib/campaigns/spend';

interface BudgetEditorProps {
  campaignId: string;
  terms: SpendTerms;
  campaignKind: string;
  canChangeEndDate: boolean;
}

const INPUT = 'min-h-11 w-full px-3 py-2 text-base sm:w-40 sm:text-sm';
const INPUT_STYLE = { borderRadius: 'var(--r-md)', border: '1px solid var(--c-line)', backgroundColor: 'transparent' };

export function BudgetEditor({ campaignId, terms, campaignKind, canChangeEndDate }: BudgetEditorProps) {
  const toast = useToast();
  const { confirm, confirmDialog } = useConfirm();
  const router = useRouter();
  const [amount, setAmount] = useState(String(terms.budgetAmount));
  const [endDate, setEndDate] = useState(terms.endDate ?? '');
  const [saving, setSaving] = useState(false);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const next = { ...terms, budgetAmount: Number(amount), endDate: canChangeEndDate ? endDate || null : terms.endDate };
    const agreed = await confirm({
      title: 'Save this budget change?',
      description: `The campaign will spend ${describeSpend(next, campaignKind)}`,
      confirmLabel: 'Save and spend',
      tone: 'primary',
    });
    if (!agreed) return;

    setSaving(true);
    try {
      const result = await updateCampaignBudget(campaignId, { budgetAmount: next.budgetAmount, endDate: next.endDate });
      if (result.success) toast.success(result.message ?? 'Budget saved');
      else toast.error('Change not saved', { description: result.error });
      router.refresh();
    } catch {
      toast.error('Change not saved', { description: 'Something went wrong. Refresh the page to check the budget.' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
    {confirmDialog}
    <form
      onSubmit={save}
      className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:flex-wrap sm:items-end"
      style={{ borderRadius: 'var(--r-xl)', border: '1px solid var(--c-line)', backgroundColor: 'var(--c-card)' }}
    >
      <label className="flex flex-col gap-1 text-xs font-medium" style={{ color: 'var(--c-ink-2)' }}>
        {terms.budgetType === 'DAILY' ? 'Budget a day (£)' : 'Total budget (£)'}
        <input
          type="number"
          inputMode="decimal"
          min={1}
          step="0.01"
          required
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          className={INPUT}
          style={INPUT_STYLE}
        />
      </label>
      {canChangeEndDate && (
        <label className="flex flex-col gap-1 text-xs font-medium" style={{ color: 'var(--c-ink-2)' }}>
          End date
          <input
            type="date"
            required
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className={INPUT}
            style={INPUT_STYLE}
          />
        </label>
      )}
      <button
        type="submit"
        disabled={saving}
        className="min-h-11 rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-60"
        style={{ border: '1px solid var(--c-line)', backgroundColor: 'var(--c-paper)', color: 'var(--c-ink)' }}
      >
        {saving ? 'Saving…' : 'Save change'}
      </button>
    </form>
    </>
  );
}
