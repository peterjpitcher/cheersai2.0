#!/usr/bin/env tsx
/**
 * Calls a Supabase edge function by name. Calling publish-queue sends every post
 * that is due, so without --apply this only says what it would call.
 */
import dotenv from "dotenv";

import { announceDatabase, readOpsArgs } from "./cli";

dotenv.config({ path: ".env.local" });

const USAGE = "Usage: npm run ops:invoke -- <function-name> [jsonPayload] [--apply]";
const args = readOpsArgs({ usage: USAGE, positionals: 2 });
const [functionName, payloadArg] = args.positionals;

if (!functionName) {
  console.error(USAGE);
  process.exit(2);
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !serviceRoleKey) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variables.");
  process.exit(2);
}

const functionUrl = `${supabaseUrl.replace(/\/+$/, "")}/functions/v1/${functionName}`;

let body = "{}";
if (payloadArg) {
  try {
    JSON.parse(payloadArg);
    body = payloadArg;
  } catch (error) {
    console.error("Payload must be valid JSON.");
    console.error(error);
    process.exit(2);
  }
}

async function main() {
  announceDatabase(args.apply);
  if (!args.apply) {
    console.log(`Would call ${functionUrl} with ${body}. Re-run with --apply to call it.`);
    return;
  }
  const response = await fetch(functionUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${serviceRoleKey}`,
      "X-Client-Info": "cheersai-ops-script",
    },
    body,
  });

  const contentType = response.headers.get("content-type") ?? "";
  let payload: unknown;
  if (contentType.includes("application/json")) {
    try {
      payload = await response.json();
    } catch (error) {
      console.warn("Failed to parse JSON response", error);
      payload = await response.text();
    }
  } else {
    payload = await response.text();
  }

  if (!response.ok) {
    console.error(`Function ${functionName} responded with ${response.status}`);
    console.error(payload);
    process.exit(1);
  }

  console.log(`✅ ${functionName} invoked successfully (${response.status})`);
  if (payload) {
    console.dir(payload, { depth: 4 });
  }
}

main().catch((error) => {
  console.error(`Unhandled error invoking ${functionName}`, error);
  process.exit(1);
});
