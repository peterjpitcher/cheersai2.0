import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { describeDatabase, parseOpsArgs } from "../../scripts/ops/cli";

const ROOT = path.resolve(__dirname, "../..");
const OPS = path.join(ROOT, "scripts/ops");
const FAKE = path.join(ROOT, "tests/fixtures/ops-fake-network.mjs");
const SCRIPTS = readdirSync(OPS).filter((file) => file.endsWith(".ts") && file !== "cli.ts");
const USER = "11111111-1111-4111-8111-111111111111";
const temp = mkdtempSync(path.join(tmpdir(), "ops-safety-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

interface Run {
  code: number;
  output: string;
  requests: string[];
}

let runs = 0;
function run(script: string, args: string[], rows: Record<string, unknown[]> = {}): Promise<Run> {
  const log = path.join(temp, `requests-${(runs += 1)}.log`);
  writeFileSync(log, "");
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", "tsx", "--import", FAKE, path.join(OPS, script), ...args],
      {
        cwd: ROOT,
        timeout: 60_000,
        env: {
          ...process.env,
          NEXT_PUBLIC_SUPABASE_URL: "https://abcdefgh.supabase.co",
          SUPABASE_SERVICE_ROLE_KEY: "not-a-real-key",
          OPS_FETCH_LOG: log,
          OPS_FAKE_ROWS: JSON.stringify(rows),
        },
      },
      (error, stdout, stderr) => {
        resolve({
          code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
          output: `${stdout}${stderr}`,
          requests: readFileSync(log, "utf8").split("\n").filter(Boolean),
        });
      },
    );
  });
}

const writes = (requests: string[]): string[] => requests.filter((line) => !/^(GET|HEAD) /.test(line));

describe("every ops script", () => {
  it.each(SCRIPTS)("%s refuses an argument it does not know, before touching anything", async (script) => {
    const result = await run(script, ["--not-a-flag"]);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("--not-a-flag");
    expect(result.requests).toEqual([]);
  }, 60_000);
});

const connection = {
  id: "c-1",
  account_id: "a-1",
  provider: "facebook",
  metadata: {},
  status: "needs_action",
  access_token: "not-a-real-token",
  display_name: null,
};

describe.each([
  ["backfill-connections.ts", [], { social_connections: [connection] }],
  ["bootstrap-super-admin.ts", ["--user", USER], { app_admins: [{ user_id: USER }] }],
  ["invoke-function.ts", ["publish-queue"], {}],
  ["seed-world-cup-2026.ts", ["--tournament-id", "t-1"], {}],
] as [string, string[], Record<string, unknown[]>][])("%s", (script, args, rows) => {
  it("writes nothing without --apply, and names the database", async () => {
    const result = await run(script, args, rows);
    expect(result.code, result.output).toBe(0);
    expect(writes(result.requests)).toEqual([]);
    expect(result.output).toContain("Dry run against the Supabase project abcdefgh");
  }, 60_000);

  it("writes with --apply, after naming the database", async () => {
    const result = await run(script, [...args, "--apply"], rows);
    expect(result.code, result.output).toBe(0);
    expect(writes(result.requests).length).toBeGreaterThan(0);
    expect(result.output).toContain("About to change the Supabase project abcdefgh");
  }, 60_000);
});

describe.each(["booking-line-backfill.ts", "calendar-fill.ts", "rewrite-event-posts.ts"])("%s --rollback", (script) => {
  it("undoes nothing without --apply", async () => {
    const result = await run(script, ["--rollback", "--plan", "plan.json"]);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("Add --apply");
    expect(result.requests).toEqual([]);
  }, 60_000);
});

describe.each(["--activate", "--pause"])("add-weekday-challenger-ads.ts %s", (mode) => {
  it("changes nothing without --apply", async () => {
    const result = await run("add-weekday-challenger-ads.ts", [mode]);
    expect(result.output).toContain("Nothing was changed. Add --apply");
    expect(result.requests).toEqual([]);
  }, 60_000);
});

describe("parseOpsArgs", () => {
  const spec = { usage: "Usage: x", switches: ["--all"], options: ["--account"], positionals: 1 };

  it("reads flags, values and words, and applies only when told to", () => {
    const args = parseOpsArgs(["name", "--account", "a", "--account", "b", "--all"], spec);
    expect([args.apply, args.has("--all"), args.value("--account"), args.values("--account"), args.positionals]).toEqual([
      false,
      true,
      "b",
      ["a", "b"],
      ["name"],
    ]);
    expect(parseOpsArgs(["--apply"], spec).apply).toBe(true);
  });

  it.each([["--aply"], ["--apply=true"], ["--account"], ["--account", "--apply"], ["one", "two"], ["--apply", "--dry-run"]])(
    "refuses %s %s",
    (...argv) => {
      expect(() => parseOpsArgs(argv.filter(Boolean), spec)).toThrow("Usage: x");
    },
  );
});

describe("describeDatabase", () => {
  it("says which database in words a person can check", () => {
    expect(describeDatabase("http://127.0.0.1:57321")).toBe("the LOCAL database at 127.0.0.1:57321");
    expect(describeDatabase("https://abc123.supabase.co")).toBe("the Supabase project abc123 (abc123.supabase.co)");
    expect(describeDatabase("https://db.example.com")).toBe("the database at db.example.com");
    expect(describeDatabase(undefined)).toContain("not set");
  });
});
