'use client';

import { RouteError, type RouteErrorProps } from '@/components/layout/route-states';

export default function LibraryError(props: RouteErrorProps) {
  return <RouteError {...props} title="Your library could not be loaded" />;
}
