// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/create/schedule/schedule-calendar', () => ({ ScheduleCalendar: () => null }));

import { weeklySeedSignature } from '@/features/create/schedule/suggestion-utils';
import { ScheduleStep } from '@/features/create/steps/schedule-step';

const brief = { contentType: 'weekly_recurring', title: 'Quiz', daysOfWeek: [2], time: '19:00', endDate: '2027-02-28' };

function open(weeklySeed: string | null, contentBrief: object = brief) {
  const onSlotsChange = vi.fn();
  const onWeeklySeed = vi.fn();
  render(
    <ScheduleStep
      contentId="d1"
      contentBrief={contentBrief as never}
      publishMode="schedule"
      selectedSlots={[]}
      onPublishModeChange={vi.fn()}
      onSlotsChange={onSlotsChange}
      accountId=""
      weeklySeed={weeklySeed}
      onWeeklySeed={onWeeklySeed}
    />,
  );
  return { onSlotsChange, onWeeklySeed };
}

afterEach(cleanup);

describe('<ScheduleStep /> weekly dates', () => {
  it('seeds a new weekly brief and says what it seeded from', () => {
    const { onSlotsChange, onWeeklySeed } = open(null);

    expect(onSlotsChange).toHaveBeenCalledTimes(1);
    expect(onWeeklySeed).toHaveBeenCalledWith(weeklySeedSignature(brief));
  });

  it('leaves the dates alone on coming back to the step, or to the draft', () => {
    expect(open(weeklySeedSignature(brief)).onSlotsChange).not.toHaveBeenCalled();
  });

  it('seeds again when the weekly brief changes', () => {
    expect(open(weeklySeedSignature(brief), { ...brief, daysOfWeek: [4] }).onSlotsChange).toHaveBeenCalled();
  });
});
