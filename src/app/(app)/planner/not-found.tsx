import { RouteNotFound } from '@/components/layout/route-states';

export default function PostNotFound() {
  return <RouteNotFound title="We could not find that post" text="It may have been deleted, or it belongs to another brand." href="/planner" linkText="Back to the planner" />;
}
