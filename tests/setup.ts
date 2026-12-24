
import { configure } from '@testing-library/dom';
import { vi } from 'vitest';
import '@testing-library/jest-dom/vitest';

// One second is too short for a dialog to open or close on a busy machine.
configure({ asyncUtilTimeout: 5000 });

const createTestStorage = (): Storage => {
  const store = new Map<string, string>();

  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => {
      store.delete(key);
    },
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
  };
};

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: createTestStorage(),
});

// Disable Framer Motion animations in tests to prevent timing issues.
// The node test environment has no DOM, so we return simple passthrough stubs.
vi.mock('framer-motion', () => ({
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  motion: new Proxy({}, { get: (_, __) => (props: Record<string, unknown>) => props['children'] ?? null }),
  AnimatePresence: ({ children }: { children: unknown }) => children,
  MotionConfig: ({ children }: { children: unknown }) => children,
  useAnimation: () => ({ start: vi.fn(), stop: vi.fn(), set: vi.fn() }),
  useMotionValue: (initial: number) => ({ get: () => initial, set: vi.fn() }),
  useTransform: () => ({ get: () => 0 }),
  useSpring: (initial: number) => ({ get: () => initial, set: vi.fn() }),
}));

// Set env vars required by src/env.ts for tests that import modules using the env singleton.
// These are mock values — no real services are called in tests.
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? 'mock-anon-key';
process.env.NEXT_PUBLIC_SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'https://mock.supabase.co';
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY ?? 'mock-openai-key';
process.env.CRON_SECRET = process.env.CRON_SECRET ?? 'mock-cron-secret';
process.env.BANNER_RENDER_URL = process.env.BANNER_RENDER_URL ?? 'http://localhost/api/internal/render-banner';

// Mock Deno global if it doesn't exist
// @ts-expect-error - implicit any on globalThis
if (!globalThis.Deno) {
    // @ts-expect-error - overriding global fetch for tests
    globalThis.Deno = {
        env: {
            get: (key: string) => {
                const env: Record<string, string> = {
                    NEXT_PUBLIC_SUPABASE_URL: "https://mock.supabase.co",
                    SUPABASE_SERVICE_ROLE_KEY: "mock-key",
                    MEDIA_BUCKET: "media",
                    ALERT_EMAIL: "test@example.com",
                    META_GRAPH_VERSION: "v19.0",
                    TOKEN_VAULT_KEY: "0".repeat(64),
                    CRON_SECRET: "mock-cron-secret",
                    BANNER_RENDER_URL: "http://localhost/api/internal/render-banner",
                };
                return env[key] || process.env[key];
            },
            toObject: () => process.env,
        },
    };
}

// `server-only` is resolved by Next's bundler, not installed as a package, so
// Vitest cannot import it. It only guards against client bundling; stub it.
vi.mock("server-only", () => ({}));

// Billing enforcement is off in production until Stage 2 is complete, so unit
// tests default to off too; guarded actions then never read app_flags through
// each test's own database mock. Tests about enforcement mock this module
// themselves (see src/lib/billing/entitlement-server.test.ts).
vi.mock("@/lib/billing/enforcement", () => ({
    BILLING_ENFORCEMENT_FLAG: "billing_enforcement",
    isBillingEnforcementEnabled: vi.fn(async () => false),
}));

// The public footer's Orange Jelly credit is an async Server Component that
// reads its line from orangejelly.co.uk. Page tests render synchronously and
// must never reach the network, so they get the built-in fallback line. The
// credit's own tests use the real module (see
// src/features/marketing/orange-jelly-credit.test.tsx).
vi.mock("@/features/marketing/orange-jelly-credit", async () => {
    const actual = await vi.importActual<typeof import("@/features/marketing/orange-jelly-credit")>(
        "@/features/marketing/orange-jelly-credit",
    );
    const { FALLBACK_CREDIT } = await import("@/lib/marketing/orange-jelly-credit");
    return {
        ...actual,
        OrangeJellyCredit: (props: Parameters<typeof actual.OrangeJellyCredit>[0]) =>
            actual.OrangeJellyCreditLine({ credit: FALLBACK_CREDIT, ...props }),
    };
});

// Management connection tests use made-up hosts; the app allows only its own origin and these.
process.env.MANAGEMENT_APP_ALLOWED_ORIGINS =
  'https://management.example.com,https://management.example.test,https://management.example';
