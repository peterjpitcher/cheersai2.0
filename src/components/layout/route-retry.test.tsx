// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/sentry/browser', () => ({ reportBrowserError: vi.fn() }));

const { default: CampaignsError } = await import('@/app/(app)/campaigns/error');
const { default: GlobalError } = await import('@/app/global-error');
const { default: PlannerError } = await import('@/app/(app)/planner/error');

afterEach(() => cleanup());

describe.each([
  ['a route screen', PlannerError],
  ['the campaigns screen', CampaignsError],
  ['the global screen', GlobalError],
])('%s', (_name, Screen) => {
  it('reads from the server again on "Try again"', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const retry = vi.fn();
    const reset = vi.fn();
    const props = { error: new Error('read failed'), retry, reset };
    render(<Screen {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
