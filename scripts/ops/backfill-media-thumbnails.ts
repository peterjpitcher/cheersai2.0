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
// Safe to run again: a picture that already has one is skipped.
//
import { pathToFileURL } from "node:url";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import sharp from "sharp";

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
  failed: string[];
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
      .eq("media_type", "image");
    if (accountId) query = query.eq("account_id", accountId);
    const { data, error } = await query.order("id", { ascending: true }).range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    const batch = (data ?? []) as Row[];
    waiting.push(...batch.filter((row) => !row.derived_variants?.thumb));
    if (batch.length < PAGE_SIZE) break;
  }

  const report: BackfillReport = { needed: waiting.length, made: 0, failed: [] };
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

      const path = `derived/${row.id}/thumb.jpg`;
      const { error: uploadError } = await db.storage.from(BUCKET).upload(path, body, {
        contentType: "image/jpeg",
        cacheControl: "31536000",
        upsert: true,
      });
      if (uploadError) throw uploadError;

      const { error: updateError } = await db
        .from("media_assets")
        .update({ derived_variants: { ...(row.derived_variants ?? {}), thumb: path } })
        .eq("id", row.id)
        .eq("account_id", row.account_id);
      if (updateError) throw updateError;
      report.made += 1;
    } catch (error) {
      console.error(`Could not make a small picture for ${row.id}:`, error);
      report.failed.push(row.id);
    }
  }
  return report;
}

async function main(): Promise<void> {
  dotenv.config({ path: ".env.local" });
  const argv = process.argv.slice(2);
  const apply = argv.includes("--apply");
  const flag = argv.indexOf("--account");
  const accountId = flag === -1 ? undefined : argv[flag + 1];
  if (flag !== -1 && !accountId) {
    console.error("--account needs an id.");
    process.exit(2);
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local.");
    process.exit(2);
  }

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
