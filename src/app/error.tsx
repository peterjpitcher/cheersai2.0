'use client';

import { RouteError, type RouteErrorProps } from '@/components/layout/route-states';

export default function RootError(props: RouteErrorProps) {
  return <RouteError {...props} title="Something went wrong" />;
}
