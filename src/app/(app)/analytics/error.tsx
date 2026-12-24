'use client';

import { RouteError, type RouteErrorProps } from '@/components/layout/route-states';

export default function AnalyticsError(props: RouteErrorProps) {
  return <RouteError {...props} title="Your results could not be loaded" />;
}
