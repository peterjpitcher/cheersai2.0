#!/usr/bin/env tsx
//
// backfill-media-thumbnails.ts
//
// Makes the small picture (derived/<id>/thumb.jpg) for images uploaded before
// grids and tiles used one. Until then they show the full picture, so nothing
// breaks if this never runs.
//
//   npm run ops:backfill-media-thumbnails                 report only (default)
//   npm run ops:backfill-media-thumbnails -- --apply      make and record them
//   add --account <id> to limit either to one brand
//
// Only finished (ready) pictures are listed. Safe to run again: a picture that
// already has one is skipped, as is one that changes while it is being made.
//
import { pathToFileURL } from "node:url";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import sharp from "sharp";

import { announceDatabase } from "./cli";

const BUCKET = process.env.MEDIA_BUCKET ?? "media";
/** The longest side, as for new uploads (THUMBNAIL_EDGE in client-derivatives). */
const EDGE = 480;
const PAGE_SIZE = 500;

interface Row {
  id: string;
  account_id: string;
  storage_path: string;
  derived_variants: Record<string, string> | null;
}

export interface BackfillReport {
  needed: number;
  made: number;
  /** Changed or removed since it was listed, so left alone. */
  skipped: number;
  failed: string[];
}

async function readRow(db: SupabaseClient, row: Row): Promise<Row | null> {
  const { data, error } = await db
    .from("media_assets")
    .select("id, account_id, storage_path, derived_variants")
    .eq("id", row.id)
    .eq("account_id", row.account_id)
    .maybeSingle();
  if (error) throw error;
  return data as Row | null;
}

export async function backfillThumbnails(
  db: SupabaseClient,
  { apply, accountId }: { apply: boolean; accountId?: string },
): Promise<BackfillReport> {
  const waiting: Row[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    let query = db
      .from("media_assets")
      .select("id, account_id, storage_path, derived_variants")
      .eq("media_type", "image")
      .eq("processed_status", "ready");
    if (accountId) query = query.eq("account_id", accountId);
    const { data, error } = await query.order("id", { ascending: true }).range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const batch = (data ?? []) as Row[];
    waiting.push(...batch.filter((row) => !row.derived_variants?.thumb));
    if (batch.length < PAGE_SIZE) break;
  }

  const report: BackfillReport = { needed: waiting.length, made: 0, skipped: 0, failed: [] };
  if (!apply) return report;

  for (const row of waiting) {
    try {
      const source = row.storage_path.startsWith(`${BUCKET}/`)
        ? row.storage_path.slice(BUCKET.length + 1)
        : row.storage_path;
      const { data: file, error: downloadError } = await db.storage.from(BUCKET).download(source);
      if (downloadError || !file) throw downloadError ?? new Error("no file");

      // rotate() applies the camera's orientation, as a browser does.
      const body = await sharp(Buffer.from(await file.arrayBuffer()))
        .rotate()
        .resize(EDGE, EDGE, { fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: 80 })
        .toBuffer();

      // Read again: the list may be many minutes old by now.
      const current = await readRow(db, row);
      if (!current || current.derived_variants?.thumb) {
        report.skipped += 1;
        continue;
      }

      const path = `derived/${row.id}/thumb.jpg`;
      const { error: uploadError } = await db.storage.from(BUCKET).upload(path, body, {
        contentType: "image/jpeg",
        cacheControl: "31536000",
        upsert: true,
      });
      if (uploadError) throw uploadError;

      // Only while the sizes are still those just read.
      let update = db
        .from("media_assets")
        .update({ derived_variants: { ...(current.derived_variants ?? {}), thumb: path } })
        .eq("id", row.id)
        .eq("account_id", row.account_id);
      update = current.derived_variants
        ? update.eq("derived_variants", JSON.stringify(current.derived_variants))
        : update.is("derived_variants", null);
      const { data: written, error: updateError } = await update.select("id");
      if (updateError) throw updateError;
      if (written?.length) {
        report.made += 1;
        continue;
      }
      report.skipped += 1;
      // The address is fixed, so a row that now records it owns the file.
      const latest = await readRow(db, row);
      if (latest?.derived_variants?.thumb !== path) {
        const { error: removeError } = await db.storage.from(BUCKET).remove([path]);
        if (removeError) throw removeError;
      }
    } catch (error) {
      console.error(`Could not make a small picture for ${row.id}:`, error);
      report.failed.push(row.id);
    }
  }
  return report;
}

/** Anything not understood stops the run: a mistyped brand must not mean every brand. */
export function readArguments(argv: string[]): { apply: boolean; accountId?: string } {
  let apply = false;
  let accountId: string | undefined;
  for (let at = 0; at < argv.length; at += 1) {
    const argument = argv[at];
    if (argument === "--apply") apply = true;
    else if (argument === "--account") {
      accountId = argv[(at += 1)];
      if (!accountId || accountId.startsWith("--")) throw new Error("--account needs an id.");
    } else throw new Error(`Unknown argument: ${argument}`);
  }
  return { apply, accountId };
}

async function main(): Promise<void> {
  dotenv.config({ path: ".env.local" });
  let options: ReturnType<typeof readArguments>;
  try {
    options = readArguments(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    process.exit(2);
  }
  const { apply, accountId } = options;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local.");
    process.exit(2);
  }

  announceDatabase(apply, url);
  const report = await backfillThumbnails(createClient(url, key, { auth: { persistSession: false } }), {
    apply,
    accountId,
  });
  console.log(JSON.stringify({ mode: apply ? "apply" : "dry run", ...report }));
  process.exit(report.failed.length ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
