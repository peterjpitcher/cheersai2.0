import { RouteNotFound } from '@/components/layout/route-states';

export default function TournamentNotFound() {
  return <RouteNotFound title="We could not find that tournament" text="It may have been deleted, or it belongs to another brand." href="/tournaments" linkText="Back to tournaments" />;
}
