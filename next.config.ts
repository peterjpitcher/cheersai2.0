import type { NextConfig } from "next";
import { legacyHostRedirects } from "@/lib/routing/legacy-host-redirects";
import { securityHeaders } from "@/lib/security/headers";
import { supabaseImagePatterns } from "@/lib/security/image-hosts";
import { readSentryLabels } from "@/lib/sentry/settings";

const nextConfig: NextConfig = {
  // Built in so that the browser's error reports name the same deploy as the server's.
  env: readSentryLabels(),
  // satori 0.33+ loads harfbuzzjs, which reads hb.wasm from its own folder at
  // runtime (__dirname). Bundled by webpack, __dirname points at .next chunks
  // and the file is missing ("ENOENT ... chunks/hb.wasm"), so every tournament
  // overlay failed after #248. Keep both external and ship the wasm.
  serverExternalPackages: ['sharp', 'satori', 'harfbuzzjs'],
  outputFileTracingIncludes: {
    '/**/*': ['./node_modules/harfbuzzjs/hb.wasm'],
  },
  images: {
    // Only this project's own public and signed storage objects.
    remotePatterns: supabaseImagePatterns(process.env.NEXT_PUBLIC_SUPABASE_URL),
  },
  typescript: {
    tsconfigPath: "./tsconfig.build.json",
  },
  async headers() {
    return securityHeaders;
  },
  async redirects() {
    return legacyHostRedirects;
  },
};

export default nextConfig;
