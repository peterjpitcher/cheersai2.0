// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { AuthProvider } from '@/components/providers/auth-provider';
import { StatusFilters } from '@/features/planner/status-filters';
import type { AppUser } from '@/lib/auth/types';

afterEach(cleanup);

describe('platform pickers', () => {
  it('still offer only Facebook and Instagram to a brand with both new switches on', () => {
    const user = { features: { linkedin: true, pinterest: true } } as unknown as AppUser;

    render(
      <AuthProvider value={user}>
        <StatusFilters />
      </AuthProvider>,
    );

    expect(screen.getByRole('button', { name: 'Facebook' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Instagram' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'LinkedIn' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pinterest' })).toBeNull();
  });
});
