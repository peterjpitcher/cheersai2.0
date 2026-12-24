/// <reference lib="dom" />
/// <reference lib="deno.unstable" />

import { CALLER_CHECK_ENFORCED, checkCaller, logCallerVerdict } from "./caller-auth.ts";
import { readPublishQueueRequest } from "./request-options.ts";
import { PUBLISH_QUEUE_VERSION } from "./version.ts";
import { PublishQueueWorker, createDefaultConfig } from "./worker.ts";

const config = createDefaultConfig();
const worker = new PublishQueueWorker(config);
const readEnv = (name: string) => Deno.env.get(name);

Deno.serve(async (request: Request) => {
  // Who is calling, before the method check and before the body is read (caller-auth.ts). With
  // CALLER_CHECK_ENFORCED on (step 2, from 23 October 2026) a refused caller gets an empty 401.
  const caller = await checkCaller(request.headers, readEnv);
  logCallerVerdict(caller, { method: request.method, enforced: CALLER_CHECK_ENFORCED });
  if (CALLER_CHECK_ENFORCED && !caller.accepted) {
    return new Response(null, { status: 401 });
  }

  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch (error) {
    console.warn("[publish-queue] received non-JSON payload", error);
  }

  const { source } = readPublishQueueRequest(payload);
  const result = await worker.processDueJobs(source);

  // A run that could not read what is due is a failure the caller must see. A smaller step
  // failing still sends what it can, and is reported through `ok: false` and `warnings`.
  const failed = "error" in result;
  return Response.json(
    { ok: !failed && !("warnings" in result), version: PUBLISH_QUEUE_VERSION, ...result },
    { status: failed ? 500 : 200 },
  );
});
