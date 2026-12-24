/**
 * What every script in this folder shares: arguments are an allow-list, nothing
 * is written without --apply, and the database is named before it is touched.
 */

export interface OpsArgsSpec {
  usage: string;
  /** Flags that stand alone, besides --apply and --dry-run. */
  switches?: readonly string[];
  /** Flags that take a value, and may be repeated. */
  options?: readonly string[];
  /** How many plain words are allowed. */
  positionals?: number;
}

export interface OpsArgs {
  /** True only when --apply was given. */
  apply: boolean;
  has(flag: string): boolean;
  value(flag: string): string | null;
  values(flag: string): string[];
  positionals: string[];
}

/** Anything not understood stops the run: a mistyped flag must never be ignored. */
export function parseOpsArgs(argv: readonly string[], spec: OpsArgsSpec): OpsArgs {
  const switches = new Set<string>();
  const options = new Map<string, string[]>();
  const positionals: string[] = [];
  const fail = (problem: string): never => {
    throw new Error(`${problem}\n${spec.usage}`);
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--apply" || arg === "--dry-run" || spec.switches?.includes(arg)) {
      switches.add(arg);
    } else if (spec.options?.includes(arg)) {
      const value = argv[(index += 1)];
      if (!value || value.startsWith("--")) fail(`${arg} needs a value.`);
      options.set(arg, [...(options.get(arg) ?? []), value!]);
    } else if (!arg.startsWith("-") && positionals.length < (spec.positionals ?? 0)) {
      positionals.push(arg);
    } else {
      fail(`Unknown argument: ${arg}`);
    }
  }
  if (switches.has("--apply") && switches.has("--dry-run")) fail("Choose --apply or --dry-run, not both.");

  return {
    apply: switches.has("--apply"),
    has: (flag) => switches.has(flag),
    value: (flag) => options.get(flag)?.at(-1) ?? null,
    values: (flag) => options.get(flag) ?? [],
    positionals,
  };
}

/** parseOpsArgs on the command line, stopping with exit code 2 on anything wrong. */
export function readOpsArgs(spec: OpsArgsSpec): OpsArgs {
  try {
    return parseOpsArgs(process.argv.slice(2), spec);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(2);
  }
}

/** A name a person can check: the Supabase project reference, or the host. */
export function describeDatabase(url: string | undefined): string {
  if (!url) return "no database (NEXT_PUBLIC_SUPABASE_URL is not set)";
  let host: string;
  try {
    host = new URL(url).host;
  } catch {
    return "a NEXT_PUBLIC_SUPABASE_URL that is not a web address";
  }
  if (/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) return `the LOCAL database at ${host}`;
  const project = /^([a-z0-9]+)\.supabase\.co$/.exec(host);
  return project ? `the Supabase project ${project[1]} (${host})` : `the database at ${host}`;
}

/** Said on stderr, so a script's own output stays as it was. */
export function announceDatabase(apply: boolean, url = process.env.NEXT_PUBLIC_SUPABASE_URL): void {
  const target = describeDatabase(url);
  console.error(apply ? `About to change ${target}.` : `Dry run against ${target}. Nothing will be changed.`);
}
