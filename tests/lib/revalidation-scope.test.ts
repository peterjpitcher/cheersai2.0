import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * A save clears only the screens it changed. Clearing "/" or the root layout
 * throws away every kept page, so it is left to the two changes that alter
 * what every screen shows: which brand is open, and which brands there are.
 */

const EVERYTHING = /revalidatePath\(\s*(['"])\/\1\s*[,)]/;

function sourceFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

describe("what a save clears", () => {
  it("never clears the whole app except to change brand or brands", () => {
    const places = sourceFiles("src")
      .filter((path) => EVERYTHING.test(readFileSync(path, "utf8")))
      .sort();

    expect(places).toEqual(["src/app/invitations/actions.ts", "src/lib/auth/actions.ts"]);
  });
});
