'use client';

import { RouteError, type RouteErrorProps } from '@/components/layout/route-states';

export default function AdminError(props: RouteErrorProps) {
  return <RouteError {...props} title="Administration could not be loaded" />;
}
