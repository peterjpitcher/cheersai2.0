'use client';

import { RouteError, type RouteErrorProps } from '@/components/layout/route-states';

export default function AppError(props: RouteErrorProps) {
  return <RouteError {...props} title="This page could not be loaded" />;
}
