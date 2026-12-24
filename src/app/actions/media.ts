'use server';

import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';

import { assertEditable } from '@/lib/content/assert-editable';
import { isSchemaMissingError } from '@/lib/supabase/errors';
import { createServiceSupabaseClient } from '@/lib/supabase/service';
import { ensureLibraryCopies } from '@/lib/library/library-copies';
import { requireEntitledContext } from '@/lib/billing/entitlement-server';
import { ownerMessage } from '@/lib/errors/owner-message';
import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('media');

/** Shown by the create wizard (tasks/SPEC-plain-error-messages.md); the detail goes to the log. */
const ATTACH_FAILED = 'We could not add your images to this post. Please try again.';

// ---------------------------------------------------------------------------
// attachMediaToContent
// ---------------------------------------------------------------------------

/**
 * Attach media items to a content item via the content_media_attachments table.
 * Replaces existing attachments with the new set, preserving order via position.
 */
export async function attachMediaToContent(
  contentItemId: string,
  mediaIds: string[],
): Promise<{ success?: boolean; error?: string }> {
  try {
    const { supabase, accountId } = await requireEntitledContext('create');

    // Verify content item belongs to this account before modifying attachments
    const { data: item, error: itemError } = await supabase
      .from('content_items')
      .select('id, status, deleted_at')
      .eq('id', contentItemId)
      .eq('account_id', accountId)
      .single();

    if (itemError || !item) {
      if (itemError) logger.error('attachMediaToContent: post lookup failed', toLoggableError(itemError), { accountId, contentItemId });
      return { error: 'We could not find this post. Please start again from Create.' };
    }

    const refusal = assertEditable(item as { status: string; deleted_at: string | null });
    if (refusal) return { error: refusal };

    // Every picture must be this brand's own. The attachment table still points
    // at media_library, so a picture without a row there is given one first.
    if (mediaIds.length > 0) {
      let allOurs: boolean;
      try {
        allOurs = await ensureLibraryCopies(createServiceSupabaseClient(), accountId, mediaIds);
      } catch (mediaError) {
        logger.error('attachMediaToContent: media ownership check failed', toLoggableError(mediaError), { accountId, contentItemId });
        return { error: ATTACH_FAILED };
      }
      if (!allOurs) {
        return { error: 'One or more selected images are not available. Reselect your media.' };
      }
    }

    // Delete existing attachments for this content item
    const { error: deleteError } = await supabase
      .from('content_media_attachments')
      .delete()
      .eq('content_item_id', contentItemId);

    if (deleteError) {
      if (!isSchemaMissingError(deleteError)) {
        logger.error('attachMediaToContent: clearing attachments failed', toLoggableError(deleteError), { accountId, contentItemId });
        return { error: ATTACH_FAILED };
      }
    }

    // Insert new attachments with position = array index
    if (mediaIds.length) {
      const rows = mediaIds.map((mediaId, index) => ({
        content_item_id: contentItemId,
        media_id: mediaId,
        position: index,
      }));

      const { error: insertError } = await supabase
        .from('content_media_attachments')
        .insert(rows);

      if (insertError) {
        if (!isSchemaMissingError(insertError)) {
          logger.error('attachMediaToContent: attachment insert failed', toLoggableError(insertError), { accountId, contentItemId });
          return { error: ATTACH_FAILED };
        }
      }
    }

    revalidatePath('/create');

    return { success: true };
  } catch (err) {
    unstable_rethrow(err);
    logger.error('attachMediaToContent failed', toLoggableError(err), { contentItemId });
    return { error: ownerMessage(err, ATTACH_FAILED) };
  }
}
