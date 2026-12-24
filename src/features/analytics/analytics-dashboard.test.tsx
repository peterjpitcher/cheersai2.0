// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AnalyticsDashboard } from '@/features/analytics/analytics-dashboard';

const refetch = vi.fn();
const failed = () => ({ data: undefined as unknown, isError: true, isLoading: false, refetch });
let query = failed();

vi.mock('@/features/analytics/hooks/use-analytics-data', () => ({
  useAnalyticsData: () => query,
}));

afterEach(() => {
  cleanup();
  query = failed();
});

describe('<AnalyticsDashboard />', () => {
  it('says the results could not be loaded and offers another go', () => {
    render(<AnalyticsDashboard />);

    expect(screen.getByRole('alert')).toHaveTextContent('Your results could not be loaded.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('says when there were more posts than the page reads', () => {
    query = {
      ...failed(),
      isError: false,
      data: { posts: [], platforms: [], contentTypes: [], bestTimes: [], truncated: { posts: true, bestTimes: false } },
    };
    render(<AnalyticsDashboard />);

    expect(screen.getByText(/the oldest are left out/)).toBeInTheDocument();
  });
});
