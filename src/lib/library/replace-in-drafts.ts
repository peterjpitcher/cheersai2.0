/**
 * Unfinished wizard drafts keep picture ids in their saved state, not in rows,
 * so replacing a picture has to rewrite them there too.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

const PAGE = 1000;

function swap(value: unknown, from: string, to: string): unknown {
  if (value === from) return to;
  if (Array.isArray(value)) return value.map((entry) => swap(entry, from, to));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, swap(entry, from, to)]));
}

/** Returns how many drafts changed, drafts in Trash included. Throws when a read or write fails. */
export async function replaceInWizardDrafts(
  supabase: SupabaseClient,
  accountId: string,
  oldAssetId: string,
  newAssetId: string,
): Promise<number> {
  let changed = 0;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('content_items')
      .select('id, body_draft')
      .eq('account_id', accountId)
      .eq('status', 'draft')
      .is('platform', null)
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;

    for (const draft of data ?? []) {
      if (!JSON.stringify(draft.body_draft ?? null).includes(oldAssetId)) continue;
      // A new revision, so a tab with the draft open is told and cannot save the old id back.
      const body = {
        ...(swap(draft.body_draft, oldAssetId, newAssetId) as Record<string, unknown>),
        revision: crypto.randomUUID(),
      };
      const previous = (draft.body_draft as { revision?: string }).revision;
      const update = supabase
        .from('content_items')
        .update({ body_draft: body, updated_at: new Date().toISOString() })
        .eq('id', draft.id)
        .eq('account_id', accountId);
      // Saved since it was read: left alone, and the old picture stays visible.
      const { data: written, error: writeError } = await (previous
        ? update.eq('body_draft->>revision', previous)
        : update.is('body_draft->>revision', null)
      ).select('id');
      if (writeError) throw writeError;
      changed += written?.length ?? 0;
    }
    if ((data ?? []).length < PAGE) return changed;
  }
}
