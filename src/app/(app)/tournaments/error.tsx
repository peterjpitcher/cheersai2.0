'use client';

import { RouteError, type RouteErrorProps } from '@/components/layout/route-states';

export default function TournamentsError(props: RouteErrorProps) {
  return <RouteError {...props} title="Your tournaments could not be loaded" />;
}
