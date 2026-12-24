// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AnalyticsDashboard } from '@/features/analytics/analytics-dashboard';

const refetch = vi.fn();
const failed = () => ({ data: undefined, isError: true, isLoading: false, refetch });

vi.mock('@/features/analytics/hooks/use-analytics-data', () => ({
  useAnalyticsData: () => failed(),
  usePlatformComparison: () => failed(),
  useContentTypeComparison: () => failed(),
  useBestTimes: () => failed(),
}));

afterEach(cleanup);

describe('<AnalyticsDashboard />', () => {
  it('says the results could not be loaded and offers another go', () => {
    render(<AnalyticsDashboard />);

    expect(screen.getByRole('alert')).toHaveTextContent('Your results could not be loaded.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalled();
  });
});
