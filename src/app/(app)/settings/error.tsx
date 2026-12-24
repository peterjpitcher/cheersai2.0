'use client';

import { RouteError, type RouteErrorProps } from '@/components/layout/route-states';

export default function SettingsError(props: RouteErrorProps) {
  return <RouteError {...props} title="Settings could not be loaded" />;
}
