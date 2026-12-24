// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UseFormReturn, FieldValues } from 'react-hook-form';

import { createDraft, createScheduledBatch, getDraft } from '@/app/actions/content';
import { getCreateModalData } from '@/features/create/create-modal-actions';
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
const autosave = vi.hoisted(() => ({}) as { conflict?: boolean; lastError?: string });
const seeds = vi.hoisted(() => [] as Array<string | null | undefined>);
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
  getCreateModalSettings: vi.fn(async () => ({ defaultEventVenue: '' })),
}));
vi.mock('@/lib/content/draft-autosave', () => ({
  useAutoSaveDraft: () => ({ save: draftSave, adopt: vi.fn(), isSaving: false, ...autosave }),
}));
vi.mock('@/features/create/generate-client', () => ({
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
  BriefStep: ({ form, onContentTypeChange }: { form: UseFormReturn<FieldValues>; onContentTypeChange: (type: 'instant_post') => void }) => (
    <><button type="button" onClick={() => onContentTypeChange('instant_post')}>Change type</button>
    <button
      type="button"
      onClick={() => {
        form.setValue('title', 'News from the pub');
        form.setValue('platforms', platforms.ticked);
      }}
    >
      Fill brief
    </button></>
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
    weeklySeed,
  }: {
    weeklySeed?: string | null;
    onPublishModeChange: (mode: 'now' | 'schedule') => void;
    onSlotsChange: (slots: ScheduleSlot[]) => void;
  }) => (seeds.push(weeklySeed), (
    <button
      type="button"
      onClick={() => {
        onPublishModeChange('schedule');
        onSlotsChange([scheduled.slot]);
      }}
    >
      Pick a date
    </button>
  )),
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
  screen.queryByText('Your brief or media has changed since these were written');

describe('<CreateWizard /> instant post, Post now', () => {
  it.each([
    ['LinkedIn only', ['linkedin']],
    ['Facebook and Instagram', ['facebook', 'instagram']],
  ])('can be sent after generating, and shows what the server said (%s)', async (_name, ticked) => {
    platforms.ticked = ticked;
    vi.mocked(createScheduledBatch).mockResolvedValue({ error: REFUSAL });

    await goToSchedule();
    next();
    fireEvent.click(await screen.findByRole('button', { name: 'Generate content' }));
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
    fireEvent.click(await screen.findByRole('button', { name: 'Generate content' }));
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

  it('says what is wrong when Next cannot move on', async () => {
    renderWizard();

    next();

    // The toast, since the brief step here shows no messages of its own.
    expect(await screen.findByText('Title is required')).toBeInTheDocument();
    expect(screen.getByText(/Step 1 of 4/)).toBeInTheDocument();
  });

  it('reads the library only once a step needs it', async () => {
    renderWizard();
    fireEvent.click(screen.getByRole('button', { name: 'Fill brief' }));
    await Promise.resolve();
    expect(getCreateModalData).not.toHaveBeenCalled();
    next();
    await screen.findByText(/Step 2 of 4/);
    await waitFor(() => expect(getCreateModalData).toHaveBeenCalledTimes(1));
  });

  it('moves one step for two quick presses of Next on the media step', async () => {
    renderWizard();
    fireEvent.click(screen.getByRole('button', { name: 'Fill brief' }));
    next();
    await screen.findByText(/Step 2 of 4/);

    next();
    next();

    await screen.findByText(/Step 3 of 4/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText(/Step 3 of 4/)).toBeInTheDocument();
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
    fireEvent.click(await screen.findByRole('button', { name: 'Generate content' }));
    await screen.findByRole('button', { name: /Approve this post/ });

    draftSave.mockResolvedValue({ error: 'We could not save your draft. Please try again.' });
    fireEvent.click(screen.getByRole('button', { name: /save as draft/i }));

    expect(await screen.findByText('Failed to save draft')).toBeInTheDocument();
    expect(screen.queryByText('Draft saved')).toBeNull();
    expect(onDraftSaved).not.toHaveBeenCalled();
  });
});

describe('<CreateWizard /> when saving or scheduling fails', () => {
  it('unlocks Next and says why when the draft cannot be created', async () => {
    platforms.ticked = ['linkedin'];
    vi.mocked(createDraft).mockRejectedValueOnce(new Error('network'));
    render(
      <ToastProvider>
        <CreateWizard accountId="acc-1" onClose={vi.fn()} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fill brief' }));

    next();

    expect(await screen.findByText('We could not save your draft. Please try again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
  });

  it.each([
    ['saves again and stays when nothing was scheduled', false],
    ['closes when some posts were made, so they are not offered again', true],
  ])('%s', async (_name, partial) => {
    platforms.ticked = ['linkedin'];
    const onClose = vi.fn();
    vi.mocked(createScheduledBatch).mockResolvedValue({ error: REFUSAL, partial });
    render(
      <ToastProvider>
        <CreateWizard accountId="acc-1" onClose={onClose} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fill brief' }));
    next();
    await screen.findByText(/Step 2 of 4/);
    next();
    fireEvent.click(await screen.findByRole('button', { name: 'Pick a date' }));
    next();
    fireEvent.click(await screen.findByRole('button', { name: 'Generate content' }));
    fireEvent.click(await screen.findByRole('button', { name: /Approve this post/ }));
    draftSave.mockClear();

    fireEvent.click(screen.getByRole('button', { name: /Schedule approved \(1\)/ }));

    await screen.findByText(REFUSAL);
    expect(onClose).toHaveBeenCalledTimes(partial ? 1 : 0);
    // One save before scheduling, and another after a clean failure.
    expect(draftSave).toHaveBeenCalledTimes(partial ? 1 : 2);
  });
});

describe('<CreateWizard /> when scheduling does not answer', () => {
  it('says to check the planner and keeps the wizard open', async () => {
    platforms.ticked = ['linkedin'];
    const onClose = vi.fn();
    vi.mocked(createScheduledBatch).mockRejectedValue(new Error('network'));
    render(
      <ToastProvider>
        <CreateWizard accountId="acc-1" onClose={onClose} />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Fill brief' }));
    next();
    await screen.findByText(/Step 2 of 4/);
    next();
    await screen.findByText(/Step 3 of 4/);
    fireEvent.click(await screen.findByRole('button', { name: 'Pick a date' }));
    next();
    fireEvent.click(await screen.findByRole('button', { name: 'Generate content' }));
    fireEvent.click(await screen.findByRole('button', { name: /Approve this post/ }));

    fireEvent.click(screen.getByRole('button', { name: /Schedule approved \(1\)/ }));

    expect(await screen.findByText(/Check the planner before trying again/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('<CreateWizard /> resumed drafts', () => {
  const weekly = { contentType: 'weekly_recurring', title: 'Quiz', daysOfWeek: [2], time: '19:00', endDate: '2027-02-28' };
  const slots = [{ key: 's', date: '2027-01-05', time: '19:00', source: 'suggestion' }];

  function resume(state: object): void {
    vi.mocked(getDraft).mockResolvedValue({
      data: { bodyDraft: { step: 2, contentType: 'weekly_recurring', brief: weekly, ...state }, aiGenerationParams: null } as never,
    });
    seeds.length = 0;
    render(
      <ToastProvider>
        <CreateWizard accountId="acc-1" onClose={vi.fn()} initialDraftId="draft-9" />
      </ToastProvider>,
    );
  }

  afterEach(() => {
    delete autosave.conflict;
    delete autosave.lastError;
  });

  it.each([
    ['passes down the seed the draft was saved with', { weeklySeed: 'saved', selectedSlots: slots }, 'saved'],
    ['counts an older draft with dates as seeded', { selectedSlots: slots }, '2|19:00|2027-02-28'],
    ['seeds an older draft that has no dates', {}, null],
  ])('%s', async (_name, state, expected) => {
    resume(state);

    await screen.findByText(/Step 3 of 4/);
    expect(seeds.at(-1)).toBe(expected);
  });

  it('forgets the seed when the type of post changes', async () => {
    resume({ weeklySeed: 'saved', selectedSlots: slots });
    await screen.findByText(/Step 3 of 4/);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Change type' }));
    seeds.length = 0;
    platforms.ticked = ['linkedin'];
    fireEvent.click(screen.getByRole('button', { name: 'Fill brief' }));

    next();
    await screen.findByText(/Step 2 of 4/);
    next();
    await screen.findByText(/Step 3 of 4/);

    expect(seeds.at(-1)).toBeNull();
  });

  it('says a draft was changed elsewhere and loads the newer one', async () => {
    autosave.conflict = true;
    autosave.lastError = 'This draft was changed somewhere else.';
    resume({});
    await screen.findByText(/Step 3 of 4/);
    expect(screen.getByRole('alert')).toHaveTextContent('changed somewhere else');
    vi.mocked(getDraft).mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Load the newer one' }));

    await waitFor(() => expect(getDraft).toHaveBeenCalledWith('draft-9'));
  });
});

describe('<CreateWizard /> reopened drafts', () => {
  const slot = { key: 'manual:1', date: '2099-05-04', time: '07:00', source: 'manual' };
  const open = (bodyDraft: object): void => {
    vi.mocked(getDraft).mockResolvedValue({ data: { bodyDraft, aiGenerationParams: null } as never });
    render(
      <ToastProvider>
        <CreateWizard accountId="acc-1" onClose={vi.fn()} initialDraftId="draft-9" />
      </ToastProvider>,
    );
  };

  it('sends a story with empty captions', async () => {
    vi.mocked(getCreateModalData).mockResolvedValue({
      mediaAssets: [{
        id: 'media-1', fileName: 'a.jpg', mediaType: 'image', tags: [], processedStatus: 'ready',
        derivedVariants: { story: 'derived/a.jpg' }, previewUrl: 'https://example.test/a.jpg',
        storyPreviewUrl: 'https://example.test/a-story.jpg',
      }],
    } as never);
    vi.mocked(createScheduledBatch).mockResolvedValue({ success: true });
    open({
      step: 3,
      contentType: 'story',
      brief: { contentType: 'story', title: 'Story', platforms: ['facebook'] },
      selectedMediaIds: ['media-1'],
      selectedSlots: [slot],
    });

    const button = await screen.findByRole('button', { name: /Schedule stories \(1\)/ });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);

    await waitFor(() => expect(createScheduledBatch).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createScheduledBatch).mock.calls[0]![0].slotCopies[0]!.copy).toEqual({
      facebook: { body: '' },
      instagram: { body: '' },
    });
  });

  it('does not call an older post out of date when nothing has changed', async () => {
    open({
      step: 3,
      contentType: 'instant_post',
      brief: { contentType: 'instant_post', title: 'Saved', platforms: ['facebook'], publishMode: 'schedule', prompt: 'Quiz' },
      selectedSlots: [slot],
      generatedSlotCopies: [
        { slotKey: slot.key, scheduledAt: '2099-05-04T07:00:00.000+01:00', status: 'ready', copy: { facebook: { body: 'Words.' }, instagram: { body: 'Words.' } } },
      ],
    });

    await screen.findByText(/1 of 1 post ready/);
    expect(screen.queryByText(/brief or media has changed/)).not.toBeInTheDocument();
  });
});

describe('<CreateWizard /> opened late in the day', () => {
  afterEach(() => vi.useRealTimers());

  it('says today has no time left', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-20T22:20:00Z'));

    render(
      <ToastProvider>
        <CreateWizard accountId="acc-1" onClose={vi.fn()} initialDate="2026-05-20" />
      </ToastProvider>,
    );

    expect(await screen.findByText(/no time left to post today/)).toBeInTheDocument();
  });
});
