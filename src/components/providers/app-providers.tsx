"use client";

import { ReactNode, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "sonner";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";

import { ToastProvider } from "@/components/providers/toast-provider";
import { AuthProvider } from "@/components/providers/auth-provider";
import { BrandGuard } from "@/components/providers/brand-guard";
import type { AppUser } from "@/lib/auth/types";

interface AppProvidersProps {
  children: ReactNode;
  user?: AppUser | null;
}

export function AppProviders({ children, user = null }: AppProvidersProps) {
  const [queryClient] = useState(() => new QueryClient());
  const showDevtools = process.env.NODE_ENV !== "production";

  return (
    <AuthProvider value={user}>
      <BrandGuard accountId={user?.activeAccountId ?? null} />
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          {children}
        </ToastProvider>
        {/* Shows the `toast` calls from sonner: useAction and the link page editor. */}
        <Toaster position="top-center" richColors />
        {showDevtools ? <ReactQueryDevtools initialIsOpen={false} /> : null}
      </QueryClientProvider>
    </AuthProvider>
  );
}
