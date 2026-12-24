// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { useForm, useWatch, type FieldValues } from 'react-hook-form';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BriefStep } from '@/features/create/steps/brief-step';

vi.mock('@/components/providers/auth-provider', () => ({
  useAuth: () => ({ features: { linkedin: true, pinterest: true } }),
}));

const form = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));

function Harness(): React.JSX.Element {
  const state = useForm<FieldValues>({ defaultValues: form.values });
  const platforms = useWatch({ control: state.control, name: 'platforms' }) as string[];
  return (
    <>
      <BriefStep form={state} onContentTypeChange={vi.fn()} />
      <output>{platforms.join(',')}</output>
    </>
  );
}

afterEach(cleanup);

describe('<BriefStep /> and stories', () => {
  const brief = (placements: string[]) => ({
    contentType: 'promotion',
    title: 'Two for one',
    platforms: ['facebook', 'linkedin'],
    placements,
  });

  it('says LinkedIn and Pinterest are not available when only stories are ticked, and unticks them', () => {
    form.values = brief(['story']);
    render(<Harness />);

    expect(screen.getByText('LinkedIn and Pinterest are not available for stories.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /LinkedIn/ })).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(/^facebook$/);
  });

  it('says they get the feed post only when both are ticked', () => {
    form.values = brief(['feed', 'story']);
    render(<Harness />);

    expect(screen.getByText('LinkedIn and Pinterest get the feed post only, not the story.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('facebook,linkedin');
  });
});

describe('<BriefStep /> advanced options', () => {
  it('names the length choices, says which is on, and makes each big enough to tap', () => {
    form.values = { contentType: 'instant_post', platforms: [], placements: ['feed'], lengthPreference: 'short' };
    render(<Harness />);

    const group = screen.getByRole('group', { name: 'Length', hidden: true });
    const buttons = within(group).getAllByRole('button', { hidden: true });
    expect(buttons.map((button) => button.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);
    for (const button of buttons) expect(button.className).toContain('min-h-11');
  });
});
