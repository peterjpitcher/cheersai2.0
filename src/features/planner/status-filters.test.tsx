// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { AuthProvider } from '@/components/providers/auth-provider';
import { StatusFilters } from '@/features/planner/status-filters';
import type { AppUser } from '@/lib/auth/types';

afterEach(cleanup);

function renderFor(features: { linkedin: boolean; pinterest: boolean }) {
  render(
    <AuthProvider value={{ features } as unknown as AppUser}>
      <StatusFilters />
    </AuthProvider>,
  );
}

describe('platform pickers', () => {
  it('add LinkedIn and Pinterest for a switched-on brand', () => {
    renderFor({ linkedin: true, pinterest: true });

    expect(screen.getByRole('button', { name: 'Facebook' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Instagram' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'LinkedIn' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Pinterest' })).toBeDefined();
  });

  it('show a brand with the switches off nothing new', () => {
    renderFor({ linkedin: false, pinterest: false });

    expect(screen.getByRole('button', { name: 'Facebook' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'LinkedIn' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pinterest' })).toBeNull();
  });
});
