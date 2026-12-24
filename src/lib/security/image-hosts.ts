import type { RemotePattern } from "next/dist/shared/lib/image-config";

/**
 * The image optimiser fetches from the project's own Supabase Storage only.
 * No usable address means no remote images, and the build still succeeds.
 */
export function supabaseImagePatterns(supabaseUrl: string | undefined): RemotePattern[] {
  try {
    const url = new URL(supabaseUrl ?? "");
    if (url.protocol !== "https:" && url.protocol !== "http:") return [];
    return [
      {
        protocol: url.protocol === "https:" ? "https" : "http",
        hostname: url.hostname,
        port: url.port,
        pathname: "/storage/v1/object/**",
      },
    ];
  } catch {
    return [];
  }
}
