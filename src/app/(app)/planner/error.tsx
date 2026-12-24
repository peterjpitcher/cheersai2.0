'use client';

import { RouteError, type RouteErrorProps } from '@/components/layout/route-states';

export default function PlannerError(props: RouteErrorProps) {
  return <RouteError {...props} title="The planner could not be loaded" />;
}
