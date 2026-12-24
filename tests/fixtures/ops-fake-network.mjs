// Preloaded into an ops script under test: no request leaves the machine. Every
// one is written down, and answered from the rows the test supplies.
import { appendFileSync } from "node:fs";

const rows = JSON.parse(process.env.OPS_FAKE_ROWS ?? "{}");

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input?.url ?? input));
  const method = String(init.method ?? input?.method ?? "GET").toUpperCase();
  appendFileSync(process.env.OPS_FETCH_LOG, `${method} ${url.host}${url.pathname}\n`);

  const headers = new Headers(init.headers);
  const table = url.pathname.split("/").pop();
  let body;
  if (url.host === "graph.facebook.com") body = { id: "page-1", name: "A page" };
  else if (url.pathname.startsWith("/auth/v1/admin/users/")) body = { id: table, email: "person@example.invalid" };
  else body = headers.get("accept")?.includes("vnd.pgrst.object") ? (rows[table]?.[0] ?? null) : (rows[table] ?? []);
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};
