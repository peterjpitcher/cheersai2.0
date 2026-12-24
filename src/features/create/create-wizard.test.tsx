// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UseFormReturn, FieldValues } from 'react-hook-form';

import { createDraft, createScheduledBatch, getDraft } from '@/app/actions/content';
import { ToastProvider } from '@/components/providers/toast-provider';
import { CreateWizard } from '@/features/create/create-wizard';
import { contentBriefSubmissionSchema } from '@/features/create/schemas/content-schemas';
import type { ScheduleSlot } from '@/types/content';

/**
 * The real wizard and the real Generate step. The Brief, Media and Schedule
 * steps are stand-ins that make the same changes to the wizard's state, and the
 * server actions are mocked.
 */

const REFUSAL = 'Connect LinkedIn before scheduling this post.';

const draftSave = vi.hoisted(() => vi.fn(async (): Promise<{ error?: string }> => ({})));
const platforms = vi.hoisted(() => ({ ticked: ['linkedin'] as string[] }));
const scheduled = vi.hoisted(() => ({
  slot: { key: 'manual:1', date: '2027-12-31', time: '11:00', source: 'manual' as const },
}));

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
  useAutoSaveDraft: () => ({ save: draftSave, isSaving: false }),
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
// Attaches one picture, which an Instagram post needs.
vi.mock('@/features/create/steps/media-step', async () => {
  const { useEffect } = await import('react');
  return {
    MediaStep: ({ onMediaChange }: { onMediaChange: (ids: string[]) => void }) => {
      useEffect(() => onMediaChange(['media-1']), [onMediaChange]);
      return null;
    },
  };
});
vi.mock('@/features/create/steps/schedule-step', () => ({
  ScheduleStep: ({
    onPublishModeChange,
    onSlotsChange,
  }: {
    onPublishModeChange: (mode: 'now' | 'schedule') => void;
    onSlotsChange: (slots: ScheduleSlot[]) => void;
  }) => (
    <button
      type="button"
      onClick={() => {
        onPublishModeChange('schedule');
        onSlotsChange([scheduled.slot]);
      }}
    >
      Pick a date
    </button>
  ),
}));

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

describe('<CreateWizard /> instant post, Schedule', () => {
  it.each([
    ['in winter (GMT)', '2027-12-31'],
    ['in summer (BST)', '2027-07-01'],
  ])('sends a brief the server accepts %s', async (_name, date) => {
    platforms.ticked = ['linkedin'];
    scheduled.slot = { ...scheduled.slot, date };
    // The first check the server makes on the brief, then its refusal.
    vi.mocked(createScheduledBatch).mockImplementation(async ({ contentType, brief }) => {
      const parsed = contentBriefSubmissionSchema.safeParse({ ...brief, contentType });
      return { error: parsed.success ? REFUSAL : parsed.error.issues[0]?.message };
    });

    await goToSchedule();
    fireEvent.click(screen.getByRole('button', { name: 'Pick a date' }));
    next();
    fireEvent.click(await screen.findByRole('button', { name: 'Generate Content' }));
    fireEvent.click(await screen.findByRole('button', { name: /Approve this post/ }));
    fireEvent.click(screen.getByRole('button', { name: /Schedule approved \(1\)/ }));

    expect(await screen.findByText(REFUSAL)).toBeInTheDocument();

    // Back to the Brief: Next checks the whole brief, the hidden time included.
    for (const step of [3, 2, 1]) {
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      await screen.findByText(new RegExp(`Step ${step} of 4`));
    }
    next();
    expect(await screen.findByText(/Step 2 of 4/)).toBeInTheDocument();
  });
});

describe('<CreateWizard /> keeping the work', () => {
  const renderWizard = (initialDraftId?: string): void => {
    render(
      <ToastProvider>
        <CreateWizard accountId="acc-1" onClose={vi.fn()} initialDraftId={initialDraftId} />
      </ToastProvider>,
    );
  };

  afterEach(() => window.history.replaceState(null, '', '/'));

  it('makes one draft for two quick presses of Next, and puts it in the address', async () => {
    window.history.replaceState(null, '', '/create');
    platforms.ticked = ['linkedin'];
    renderWizard();
    fireEvent.click(screen.getByRole('button', { name: 'Fill brief' }));

    next();
    next();
    await screen.findByText(/Step 2 of 4/);

    expect(createDraft).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('?draft=draft-1');
  });

  it('resumes a saved draft at the step it reached', async () => {
    vi.mocked(getDraft).mockResolvedValue({
      data: {
        bodyDraft: { step: 2, contentType: 'instant_post', brief: { contentType: 'instant_post', title: 'Saved', platforms: ['facebook'] } },
        aiGenerationParams: null,
      } as never,
    });
    renderWizard('draft-9');

    expect(await screen.findByText(/Step 3 of 4/)).toBeInTheDocument();
  });

  it('shows why a draft would not load, and never a blank form that could save over it', async () => {
    vi.mocked(getDraft).mockResolvedValue({ error: 'We could not load your draft. Please try again.' });
    renderWizard('draft-9');

    expect(await screen.findByRole('alert')).toHaveTextContent('We could not load your draft.');
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
    expect(createDraft).not.toHaveBeenCalled();
  });
});

describe('<CreateWizard /> Save as Draft', () => {
  it('stays put and says why when the save fails', async () => {
    platforms.ticked = ['linkedin'];
    const onDraftSaved = vi.fn();
    render(
      <ToastProvider>
        <CreateWizard accountId="acc-1" onClose={vi.fn()} onDraftSaved={onDraftSaved} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fill brief' }));
    next();
    await screen.findByText(/Step 2 of 4/);
    next();
    fireEvent.click(await screen.findByRole('button', { name: 'Pick a date' }));
    next();
    fireEvent.click(await screen.findByRole('button', { name: 'Generate Content' }));
    await screen.findByRole('button', { name: /Approve this post/ });

    draftSave.mockResolvedValue({ error: 'We could not save your draft. Please try again.' });
    fireEvent.click(screen.getByRole('button', { name: /save as draft/i }));

    expect(await screen.findByText('Failed to save draft')).toBeInTheDocument();
    expect(screen.queryByText('Draft saved')).toBeNull();
    expect(onDraftSaved).not.toHaveBeenCalled();
  });
});
