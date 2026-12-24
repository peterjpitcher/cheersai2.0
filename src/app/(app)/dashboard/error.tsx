'use client';

import { RouteError, type RouteErrorProps } from '@/components/layout/route-states';

export default function DashboardError(props: RouteErrorProps) {
  return <RouteError {...props} title="Your dashboard could not be loaded" />;
}
