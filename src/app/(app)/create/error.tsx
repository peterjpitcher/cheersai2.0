'use client';

import { RouteError, type RouteErrorProps } from '@/components/layout/route-states';

export default function CreateError(props: RouteErrorProps) {
  return <RouteError {...props} title="Create could not be loaded" />;
}
