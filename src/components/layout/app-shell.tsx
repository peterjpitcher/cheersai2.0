'use client';

import { BottomNav } from '@/components/layout/bottom-nav';
import { TopRail } from '@/components/layout/top-rail';

interface AppShellProps {
  children: React.ReactNode;
  /** The bell in the top bar, passed in so its count can stream. */
  notificationBell?: React.ReactNode;
  signOutAction?: () => Promise<void>;
}

/**
 * Responsive application shell with top-rail navigation layout.
 *
 * - All viewports: TopRail sticky header (52px) with brand, nav (desktop), actions.
 * - Mobile (< 640px): BottomNav (44px) with 4 items + Create FAB.
 * - Desktop: full nav in TopRail, no bottom bar.
 *
 * TopRail is position: sticky so content flows naturally below it.
 */
export function AppShell({
  children,
  notificationBell,
  signOutAction,
}: AppShellProps) {
  return (
    <div data-app data-touch className="min-h-screen bg-white font-sans" style={{ color: 'var(--c-ink)' }}>
      {/* First thing a keyboard reaches: past the header to the page itself. */}
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-[60] focus:flex focus:min-h-11 focus:items-center focus:rounded-md focus:bg-white focus:px-4 focus:text-sm focus:font-semibold focus:shadow-md"
      >
        Skip to content
      </a>

      {/* Sticky top navigation */}
      <TopRail
        notificationBell={notificationBell}
        signOutAction={signOutAction}
      />

      {/* Main content -- bottom padding on mobile for BottomNav clearance */}
      <main id="main" tabIndex={-1} className="w-full [&_[id]]:scroll-mt-[68px] px-4 pt-6 pb-[var(--bottom-nav-h)] sm:px-6 sm:pb-0 lg:px-8 xl:px-12 2xl:px-16">
        {children}
      </main>

      {/* Bottom nav: mobile only */}
      <div className="sm:hidden">
        <BottomNav />
      </div>
    </div>
  );
}
