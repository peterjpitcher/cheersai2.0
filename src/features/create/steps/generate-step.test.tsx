// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GenerateStep } from '@/features/create/steps/generate-step';
import type { SlotGeneratedCopy } from '@/types/content';

vi.mock('@/features/create/generate-client', () => ({ generateContent: vi.fn(), regenerateWithModifier: vi.fn() }));
vi.mock('@/app/(app)/connections/pinterest-wizard-actions', () => ({ loadPinterestPinDefaults: vi.fn() }));
vi.mock('@/features/create/media/media-picker', () => ({ MediaPicker: () => null }));
vi.mock('@/components/providers/toast-provider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));

afterEach(cleanup);

function Harness() {
  const [copies, setCopies] = useState<SlotGeneratedCopy[]>([
    {
      slotKey: 'slot-1',
      scheduledAt: '2026-12-30T18:00:00.000Z',
      status: 'ready',
      copy: { facebook: { body: 'Hello' }, instagram: { body: 'Hello' } },
    },
  ]);
  return (
    <GenerateStep
      contentId="content-1"
      contentBrief={{ contentType: 'instant_post', title: 'Test', platforms: ['facebook'] } as never}
      selectedSlots={[{ key: 'slot-1', date: '2026-12-30', time: '18:00', source: 'manual' }]}
      generatedSlotCopies={copies}
      onSlotCopiesChange={setCopies}
      selectedMediaIds={[]}
      publishMode="schedule"
      isContextStale={false}
      onGeneratedWithContext={vi.fn()}
      onSaveDraft={vi.fn()}
      onScheduleAll={vi.fn()}
      onQueueAll={vi.fn()}
      isSubmitting={false}
      accountId="acc-1"
    />
  );
}

describe('<GenerateStep /> caption box', () => {
  it('keeps a space or new line typed at the end', () => {
    render(<Harness />);
    fireEvent.click(screen.getByLabelText('Ready').closest('button')!);
    const box = () => screen.getByLabelText('Final publish preview') as HTMLTextAreaElement;

    fireEvent.change(box(), { target: { value: 'Hello ' } });
    expect(box().value).toBe('Hello ');

    fireEvent.change(box(), { target: { value: 'Hello\n' } });
    expect(box().value).toBe('Hello\n');
  });
});
