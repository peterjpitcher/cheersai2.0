'use client';

import { RouteError, type RouteErrorProps } from '@/components/layout/route-states';

export default function LinkInBioError(props: RouteErrorProps) {
  return <RouteError {...props} title="Your link in bio page could not be loaded" />;
}
