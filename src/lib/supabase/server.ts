import { cookies } from "next/headers";
import { createServerClient, type CookieOptions } from "@supabase/ssr";

import { env } from "@/env";

export async function createServerSupabaseClient() {
  const cookieStore = await cookies();

  return createServerClient(
    env.client.NEXT_PUBLIC_SUPABASE_URL,
    env.client.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        /**
         * Called only when the session itself changes (refreshed, signed in or
         * out). Actions and route handlers can store that; a page being drawn
         * cannot, and the store throws. Nothing is written otherwise: in an
         * action any cookie write makes Next redraw the whole page.
         */
        setAll(cookiesToSet: { name: string; value: string; options?: CookieOptions }[]) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => {
              cookieStore.set(name, value, options);
            });
          } catch {
            // Drawing a page: the next action or route stores the session.
          }
        },
      },
    },
  );
}
