import { RouteNotFound } from '@/components/layout/route-states';

export default function NotFound() {
  return <RouteNotFound title="Page not found" text="The address may be wrong, or the page has moved." href="/" linkText="Go to the home page" />;
}
