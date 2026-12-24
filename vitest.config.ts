import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

process.env.TZ ??= "Europe/London";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts", "src/**/*.test.ts", "src/**/*.test.tsx"],
    setupFiles: ["./tests/setup.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary", "lcov"],
      include: [
        "src/**/*.ts",
        "src/**/*.tsx",
        // The Facebook and Instagram sender and what it shares with the app.
        "supabase/functions/publish-queue/**/*.ts",
        "supabase/functions/_shared/**/*.ts",
      ],
      exclude: [
        "src/**/*.test.ts",
        "src/**/*.test.tsx",
        "src/**/types.ts",
        "src/**/*.d.ts",
        "src/env.ts",
      ],
      thresholds: {
        // Floors. A figure may be raised, not lowered.
        "src/lib/auth/**": {
          branches: 80,
          functions: 80,
          lines: 80,
          statements: 80,
        },
        "src/lib/publishing/**": {
          // Aimed at 85; the suite reaches 84.3.
          branches: 84,
          functions: 85,
          lines: 85,
          statements: 85,
        },
        "src/lib/scheduling/**": {
          // Aimed at 90; the suite reaches 85.
          branches: 85,
          functions: 90,
          lines: 90,
          statements: 90,
        },
        "supabase/functions/publish-queue/**": {
          branches: 76,
          functions: 93,
          lines: 84,
          statements: 83,
        },
      },
    },
  },
  resolve: {
    alias: [
      { find: "@", replacement: resolve(__dirname, "src") },
      { find: /^npm:@supabase\/supabase-js@2/, replacement: "@supabase/supabase-js" },
      { find: /^https:\/\/esm\.sh\/@supabase\/supabase-js@2.*/, replacement: "@supabase/supabase-js" },
      { find: /^https:\/\/esm\.sh\/luxon@.*/, replacement: "luxon" }
    ]
  },
  css: {
    postcss: {
      plugins: [],
    },
  },
});
