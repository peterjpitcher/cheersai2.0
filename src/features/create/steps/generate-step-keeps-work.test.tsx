// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ToastProvider } from '@/components/providers/toast-provider';
import { generationBasis } from '@/features/create/generation-context';
import { generateContent, regenerateWithModifier } from '@/features/create/generate-client';
import type { ContentBrief } from '@/features/create/schemas/content-schemas';
import { GenerateStep } from '@/features/create/steps/generate-step';
import type { ScheduleSlot, SlotGeneratedCopy } from '@/types/content';

vi.mock('@/features/create/generate-client', () => ({
  generateContent: vi.fn(),
  regenerateWithModifier: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const BRIEF = { contentType: 'promotion', title: 'Pizza night', prompt: 'Two for one.', platforms: ['facebook'], endDate: '2027-01-31' };

const slots = (count: number): ScheduleSlot[] =>
  Array.from({ length: count }, (_, i) => ({ key: `s${i}`, date: `2027-01-${String(i + 1).padStart(2, '0')}`, time: '09:00', source: 'manual' }));

const answer = (body: string) => ({ data: { copy: { facebook: { body }, instagram: { body } }, warnings: [] } }) as never;

const card = (slot: ScheduleSlot, body: string, extra: Partial<SlotGeneratedCopy> = {}): SlotGeneratedCopy => ({
  slotKey: slot.key,
  scheduledAt: `${slot.date}T09:00:00.000+00:00`,
  status: 'ready',
  copy: { facebook: { body }, instagram: { body } },
  ...extra,
});

const seen: { latest: SlotGeneratedCopy[] } = { latest: [] };
const onScheduleAll = vi.fn();

function Harness({ brief = BRIEF, count, initial = [] }: { brief?: Record<string, unknown>; count: number; initial?: SlotGeneratedCopy[] }) {
  const [copies, setCopies] = useState<SlotGeneratedCopy[]>(initial);
  useEffect(() => {
    seen.latest = copies;
  }, [copies]);
  return (
    <ToastProvider>
      <GenerateStep
        contentId="draft-1"
        contentBrief={brief as unknown as ContentBrief}
        selectedSlots={slots(count)}
        generatedSlotCopies={copies}
        onSlotCopiesChange={setCopies}
        selectedMediaIds={['media-1']}
        publishMode="schedule"
        isContextStale={false}
        onGeneratedWithContext={vi.fn()}
        onSaveDraft={vi.fn()}
        onScheduleAll={onScheduleAll}
        onQueueAll={vi.fn()}
        isSubmitting={false}
        accountId="acc-1"
        libraryItems={[]}
        bannerDefaults={null}
      />
    </ToastProvider>
  );
}

const open = (day: number) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`${day} Jan, 09:00`) }));
const preview = () => screen.getByLabelText('Final publish preview') as HTMLTextAreaElement;

describe('<GenerateStep /> writing posts', () => {
  it('writes six posts at once, not one after another', async () => {
    let inFlight = 0;
    let most = 0;
    vi.mocked(generateContent).mockImplementation(async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return answer('Written.');
    });
    render(<Harness count={8} />);

    fireEvent.click(screen.getByRole('button', { name: /generate all \(8\)/i }));
    await waitFor(() => expect(seen.latest.filter((c) => c.status === 'ready')).toHaveLength(8));

    expect(most).toBe(6);
  });

  it('keeps what the owner types on one post while another is being rewritten', async () => {
    let finish: (value: never) => void = () => {};
    vi.mocked(generateContent).mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const [first, second] = slots(2) as [ScheduleSlot, ScheduleSlot];
    render(<Harness count={2} initial={[card(first, 'First.'), card(second, 'Second.')]} />);

    open(1);
    fireEvent.click(screen.getByRole('button', { name: /^Regenerate$/ }));
    open(2);
    fireEvent.change(preview(), { target: { value: 'My own words.' } });
    finish(answer('New first.'));

    await waitFor(() => expect(seen.latest[0]?.copy?.facebook.body).toBe('New first.'));
    expect(seen.latest[1]?.copy?.facebook.publishBodyOverride).toBe('My own words.');
  });

  it('sends the text as it reads now with a quick change, and can undo it', async () => {
    vi.mocked(regenerateWithModifier).mockResolvedValue(answer('Shorter.'));
    const [first] = slots(1) as [ScheduleSlot];
    render(<Harness count={1} initial={[card(first, 'First.')]} />);

    open(1);
    fireEvent.change(preview(), { target: { value: 'Edited by hand.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make shorter' }));

    await waitFor(() => expect(seen.latest[0]?.copy?.facebook.body).toBe('Shorter.'));
    expect(vi.mocked(regenerateWithModifier).mock.calls[0]?.[3]?.currentCopy?.facebook).toBe('Edited by hand.');

    fireEvent.click(screen.getByRole('button', { name: /undo/i }));
    expect(seen.latest[0]?.copy?.facebook.publishBodyOverride).toBe('Edited by hand.');
  });

  it('keeps the old words and says why when a rewrite fails', async () => {
    vi.mocked(generateContent).mockResolvedValue({ error: 'We could not write the copy just now.' });
    const [first] = slots(1) as [ScheduleSlot];
    render(<Harness count={1} initial={[card(first, 'First.')]} />);

    open(1);
    fireEvent.click(screen.getByRole('button', { name: /^Regenerate$/ }));

    await screen.findAllByText(/We could not write the copy just now/);
    expect(seen.latest[0]?.copy?.facebook.body).toBe('First.');
    expect(seen.latest[0]?.status).toBe('ready');
  });

  it('will not schedule words written from an older brief until the owner decides', async () => {
    const [first] = slots(1) as [ScheduleSlot];
    const basis = generationBasis(BRIEF, ['media-1']);
    const initial = [card(first, 'Old words.', { approved: true, basis })];
    render(<Harness count={1} initial={initial} brief={{ ...BRIEF, prompt: 'Three for two.' }} />);

    expect(screen.getByText('Your brief or media has changed since these were written')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Schedule/ })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Keep them as they are' }));
    expect(screen.queryByText('Your brief or media has changed since these were written')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Schedule/ })).toBeEnabled();
  });

  it('asks before writing over edited posts', async () => {
    vi.mocked(generateContent).mockResolvedValue(answer('New.'));
    const [first] = slots(1) as [ScheduleSlot];
    render(<Harness count={1} initial={[card(first, 'First.', { approved: true })]} />);

    fireEvent.click(screen.getByRole('button', { name: /regenerate all/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /cancel|keep/i }));

    expect(generateContent).not.toHaveBeenCalled();
    expect(seen.latest[0]?.copy?.facebook.body).toBe('First.');
  });
});
