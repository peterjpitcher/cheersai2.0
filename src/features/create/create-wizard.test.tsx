// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UseFormReturn, FieldValues } from 'react-hook-form';

import { createScheduledBatch } from '@/app/actions/content';
import { ToastProvider } from '@/components/providers/toast-provider';
import { CreateWizard } from '@/features/create/create-wizard';

/**
 * The real wizard and the real Generate step. The Brief, Media and Schedule
 * steps are stand-ins that make the same changes to the wizard's state, and the
 * server actions are mocked.
 */

const REFUSAL = 'Connect LinkedIn before scheduling this post.';

const platforms = vi.hoisted(() => ({ ticked: ['linkedin'] as string[] }));

// The shared stub in tests/setup.ts makes a new `motion.div` on every render,
// which remounts the step and loses its state. The wizard needs a stable one.
vi.mock('framer-motion', () => {
  const Div = ({ children }: { children?: React.ReactNode }): React.ReactNode => <div>{children}</div>;
  return {
    motion: { div: Div },
    AnimatePresence: ({ children }: { children?: React.ReactNode }): React.ReactNode => children,
  };
});
vi.mock('@/app/actions/content', () => ({
  createDraft: vi.fn(async () => ({ id: 'draft-1' })),
  getDraft: vi.fn(),
  saveDraft: vi.fn(async () => ({})),
  createScheduledBatch: vi.fn(),
}));
vi.mock('@/app/actions/media', () => ({ attachMediaToContent: vi.fn(async () => ({})) }));
vi.mock('@/features/create/create-modal-actions', () => ({
  getCreateModalData: vi.fn(async () => ({ mediaAssets: [] })),
}));
vi.mock('@/lib/content/draft-autosave', () => ({
  useAutoSaveDraft: () => ({ save: vi.fn(), isSaving: false }),
}));
vi.mock('@/app/actions/ai-generate', () => ({
  generateContent: vi.fn(async () => ({
    data: {
      copy: {
        facebook: { body: 'Facebook words' },
        instagram: { body: 'Instagram words' },
        linkedin: { body: 'LinkedIn words' },
      },
      warnings: [],
    },
  })),
  regenerateWithModifier: vi.fn(),
}));
vi.mock('@/features/create/steps/brief-step', () => ({
  BriefStep: ({ form }: { form: UseFormReturn<FieldValues> }) => (
    <button
      type="button"
      onClick={() => {
        form.setValue('title', 'News from the pub');
        form.setValue('platforms', platforms.ticked);
      }}
    >
      Fill brief
    </button>
  ),
}));
vi.mock('@/features/create/steps/media-step', () => ({ MediaStep: () => null }));
vi.mock('@/features/create/steps/schedule-step', () => ({ ScheduleStep: () => null }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const next = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
};

async function goToSchedule(): Promise<void> {
  render(
    <ToastProvider>
      <CreateWizard accountId="acc-1" onClose={vi.fn()} />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Fill brief' }));
  next();
  await screen.findByText(/Step 2 of 4/);
  next();
  await screen.findByText(/Step 3 of 4/);
}

const staleBanner = (): HTMLElement | null =>
  screen.queryByText('Your media or schedule has changed since generation');

describe('<CreateWizard /> instant post, Post Now', () => {
  it.each([
    ['LinkedIn only', ['linkedin']],
    ['Facebook and Instagram', ['facebook', 'instagram']],
  ])('can be sent after generating, and shows what the server said (%s)', async (_name, ticked) => {
    platforms.ticked = ticked;
    vi.mocked(createScheduledBatch).mockResolvedValue({ error: REFUSAL });

    await goToSchedule();
    next();
    fireEvent.click(await screen.findByRole('button', { name: 'Generate Content' }));
    fireEvent.click(await screen.findByRole('button', { name: /Approve this post/ }));

    expect(staleBanner()).toBeNull();

    // Back and Next again: the stand-in slot is rebuilt with a new clock time.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await screen.findByText(/Step 3 of 4/);
    next();

    const post = await screen.findByRole('button', { name: /Post approved \(1\)/ });
    expect(staleBanner()).toBeNull();
    expect(post).toBeEnabled();

    fireEvent.click(post);
    await waitFor(() => expect(createScheduledBatch).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(REFUSAL)).toBeInTheDocument();
  });
});
