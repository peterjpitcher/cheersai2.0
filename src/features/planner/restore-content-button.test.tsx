// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const restorePlannerContent = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock('@/app/(app)/planner/actions', () => ({ restorePlannerContent }));
vi.mock('@/components/providers/toast-provider', () => ({ useToast: () => toast }));

import { RestoreContentButton } from '@/features/planner/restore-content-button';

afterEach(cleanup);

describe('<RestoreContentButton />', () => {
  it('says so when the post came back as a draft', async () => {
    const notice = 'It came back as a draft because its time has passed.';
    restorePlannerContent.mockResolvedValue({ ok: true, notice });
    render(<RestoreContentButton contentId="c1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Post restored', { description: notice }));
  });
});
