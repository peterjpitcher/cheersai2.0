// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PostingDefaultsForm } from '@/features/settings/posting-defaults-form';
import type { PostingDefaults } from '@/lib/settings/data';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/components/providers/toast-provider', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
const save = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@/app/(app)/settings/actions', () => ({ updatePostingDefaults: save }));

afterEach(cleanup);

describe('<PostingDefaultsForm /> banner settings', () => {
  it('offers only the switch, since nothing reads a position or colour from here', async () => {
    const data = {
      timezone: 'Europe/London',
      defaultPostingTime: '12:00',
      facebookLocationId: '',
      instagramLocationId: '',
      notifications: { emailFailures: true, emailTokenExpiring: true },
      bannerDefaults: { bannersEnabled: true, bannerPosition: 'left', bannerBg: '#a57626', bannerTextColour: '#ffffff' },
    } as unknown as PostingDefaults;

    render(<PostingDefaultsForm data={data} />);

    expect(screen.getByLabelText(/Banners on by default/)).toBeInTheDocument();
    expect(screen.queryByText(/position|colour/i)).not.toBeInTheDocument();

    fireEvent.submit(screen.getByRole('button', { name: /save posting defaults/i }).closest('form')!);
    // What was stored before is sent back as it was.
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ bannerDefaults: data.bannerDefaults }),
      ),
    );
  });
});
