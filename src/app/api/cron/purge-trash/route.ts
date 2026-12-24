import { NextResponse } from "next/server";
import { DateTime } from "luxon";

import { ID_CHUNK, postIdsWithSentJobs } from "@/lib/content/sent-posts";
import { TRASH_RETENTION_DAYS } from "@/lib/content/trash-retention";
import { isSchemaMissingError } from "@/lib/supabase/errors";
import { tryCreateServiceSupabaseClient } from "@/lib/supabase/service";
import { verifyCronAuth } from "@/lib/security/cron-auth";

/** Most posts removed in one run; anything left goes the next night. */
const PURGE_BATCH_SIZE = 200;
const PURGE_PAGE = 500;

/** Deletes a few ids at a time, so each request stays short. */
async function deleteInChunks(
  service: NonNullable<ReturnType<typeof tryCreateServiceSupabaseClient>>,
  ids: string[],
  cutoff: string,
): Promise<{ data: Array<{ id: string }>; error: { message: string; code?: string } | null }> {
  const removed: Array<{ id: string }> = [];
  for (let start = 0; start < ids.length; start += ID_CHUNK) {
    const { data, error } = await service
      .from("content_items")
      .delete()
      .in("id", ids.slice(start, start + ID_CHUNK))
      .lt("deleted_at", cutoff)
      .not("status", "in", "(posted,published,publishing)")
      .select("id");
    if (error) return { data: removed, error };
    removed.push(...((data ?? []) as Array<{ id: string }>));
  }
  return { data: removed, error: null };
}

async function handle(request: Request) {
  const auth = verifyCronAuth(request);
  if (!auth.authorised) {
    return NextResponse.json({ error: auth.errorMessage }, { status: auth.errorStatus ?? 401 });
  }

  const result = await purgeOldTrash();
  return NextResponse.json(result.body, { status: result.status });
}

async function purgeOldTrash(): Promise<{ status: number; body: Record<string, unknown> }> {
  const service = tryCreateServiceSupabaseClient();
  if (!service) {
    return {
      status: 500,
      body: { error: "Supabase service role is not configured" },
    };
  }

  const cutoff = DateTime.utc().minus({ days: TRASH_RETENTION_DAYS }).toISO();
  if (!cutoff) {
    return {
      status: 200,
      body: { deletedCount: 0, message: "No cutoff determined" },
    };
  }

  try {
    // A post that went out, or may have, is never purged: deleting it only
    // hides it here. Kept posts stay in the list, so it is read page by page
    // and they are dropped before the batch size applies.
    const ids: string[] = [];
    let expiredError: { message: string; code?: string } | null = null;
    for (let from = 0; ids.length < PURGE_BATCH_SIZE; from += PURGE_PAGE) {
      const { data: expired, error } = await service
        .from("content_items")
        .select("id")
        .lt("deleted_at", cutoff)
        .not("status", "in", "(posted,published,publishing)")
        .order("deleted_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + PURGE_PAGE - 1);
      if (error) {
        expiredError = error;
        break;
      }
      const page = ((expired ?? []) as Array<{ id: string }>).map((row) => row.id);
      const sent = await postIdsWithSentJobs(service, page);
      ids.push(...page.filter((id) => !sent.has(id)));
      if (page.length < PURGE_PAGE) break;
    }
    ids.splice(PURGE_BATCH_SIZE);

    const { data, error } = expiredError || !ids.length
      ? { data: [], error: expiredError }
      : await deleteInChunks(service, ids, cutoff);

    if (error) {
      if (isSchemaMissingError(error)) {
        return {
          status: 200,
          body: { deletedCount: 0, message: "content_items table not present" },
        };
      }
      return {
        status: 500,
        body: {
          error: "Failed to purge trashed content",
          message: error.message,
        },
      };
    }

    return {
      status: 200,
      body: {
        deletedCount: data?.length ?? 0,
        cutoff,
      },
    };
  } catch (error) {
    return {
      status: 500,
      body: {
        error: "Unexpected error while purging trash",
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
