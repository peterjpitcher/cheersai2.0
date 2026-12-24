// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const restorePlannerContent = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('@/app/(app)/planner/actions', () => ({ restorePlannerContent }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/components/providers/toast-provider', () => ({ useToast: () => toast }));

import { RestoreContentButton } from '@/features/planner/restore-content-button';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('<RestoreContentButton />', () => {
  it('says so when the post came back as a draft', async () => {
    const notice = 'It came back as a draft because its time has passed.';
    restorePlannerContent.mockResolvedValue({ ok: true, notice });
    render(<RestoreContentButton contentId="c1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Post restored', { description: notice }));
  });

  it('says why when the post cannot be restored', async () => {
    restorePlannerContent.mockResolvedValue({ error: 'That post could not be found.' });
    render(<RestoreContentButton contentId="c1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not restore post', { description: 'That post could not be found.' }));
  });
});
