import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

import checkedSupabaseReads from "./eslint-rules/checked-supabase-reads.mjs";
import uncheckedBaseline from "./eslint-rules/unchecked-reads-baseline.json" with { type: "json" };

// Square brackets in a route folder are a character class to the file matcher.
const literalPaths = Object.keys(uncheckedBaseline).map((file) => file.replace(/[[\]()]/g, "\\$&"));

const eslintConfig = [
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    files: ["src/**/*.{ts,tsx}", "supabase/functions/**/*.ts"],
    ignores: ["**/*.test.{ts,tsx}"],
    plugins: { local: { rules: { "checked-supabase-reads": checkedSupabaseReads } } },
    rules: { "local/checked-supabase-reads": "error" },
  },
  {
    // Not converted yet. The count in each file is frozen and can only fall:
    // tests/lib/supabase/unchecked-reads.test.ts enforces it (lower the number
    // in the baseline when you convert a read).
    files: literalPaths,
    rules: { "local/checked-supabase-reads": "off" },
  },
  {
    ignores: [
      "node_modules/**",
      ".claude/**",
      ".next/**",
      ".vercel/**",
      "coverage/**",
      "out/**",
      "build/**",
      "next-env.d.ts",
    ],
  },
];

export default eslintConfig;
