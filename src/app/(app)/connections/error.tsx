'use client';

import { RouteError, type RouteErrorProps } from '@/components/layout/route-states';

export default function ConnectionsError(props: RouteErrorProps) {
  return <RouteError {...props} title="Your connections could not be loaded" />;
}
