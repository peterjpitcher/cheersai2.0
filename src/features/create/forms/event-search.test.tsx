// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useForm, type FieldValues } from 'react-hook-form';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EventFields } from '@/features/create/forms/event-fields';

const list = vi.hoisted(() => vi.fn());
vi.mock('@/components/providers/auth-provider', () => ({ useAuth: () => ({ features: { managementImport: true } }) }));
vi.mock('@/app/(app)/create/actions', () => ({ listManagementEventOptions: list, getManagementEventPrefill: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Harness() {
  return <EventFields form={useForm<FieldValues>()} />;
}

describe('searching the events to import', () => {
  it('searches once after a pause in typing, and shows a readable date', async () => {
    vi.useFakeTimers();
    list.mockResolvedValue({ ok: true, data: [{ id: '1', name: 'Quiz', date: '2026-12-31', time: '19:30:00' }] });
    render(<Harness />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Import from events' }));
    });
    list.mockClear();
    for (const value of ['q', 'qu', 'qui']) fireEvent.change(screen.getByLabelText('Search events'), { target: { value } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith({ query: 'qui' });
    expect(screen.getByText('Thu 31 Dec 2026, 19:30')).toBeInTheDocument();
  });
});
