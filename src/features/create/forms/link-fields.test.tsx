// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { useForm, type FieldValues, type UseFormReturn } from 'react-hook-form';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BriefStep } from '@/features/create/steps/brief-step';

vi.mock('@/components/providers/auth-provider', () => ({ useAuth: () => null }));

afterEach(cleanup);

const held = {} as { form: UseFormReturn<FieldValues> };

function Harness({ values }: { values: FieldValues }) {
  const form = useForm<FieldValues>({ defaultValues: values });
  useEffect(() => {
    held.form = form;
  }, [form]);
  return <BriefStep form={form} onContentTypeChange={vi.fn()} />;
}

const show = (values: FieldValues) => render(<Harness values={{ title: '', platforms: ['facebook'], ...values }} />);

describe('the link on a brief', () => {
  it.each([
    ['instant_post', {}],
    ['promotion', { placements: ['feed'] }],
    ['event', { placements: ['feed', 'story'] }],
    ['weekly_recurring', { placement: 'feed', daysOfWeek: [1] }],
  ])('can be given for a %s', (contentType, extra) => {
    show({ contentType, ...extra });

    fireEvent.change(screen.getByLabelText('Link (optional)'), { target: { value: 'https://pub.test/book' } });

    expect(held.form.getValues('ctaLinks')).toEqual({ facebook: 'https://pub.test/book', instagram: 'https://pub.test/book' });
    expect(screen.getByLabelText('Button text (optional)')).toBeEnabled();
  });

  it.each([
    ['story', {}],
    ['event', { placements: ['story'] }],
    ['weekly_recurring', { placement: 'story', daysOfWeek: [1] }],
  ])('is not offered where only stories are made (%s)', (contentType, extra) => {
    show({ contentType, ...extra });

    expect(screen.queryByLabelText('Link (optional)')).not.toBeInTheDocument();
  });

  it('keeps two different imported links until the owner types', () => {
    const ctaLinks = { facebook: 'https://pub.test/f', instagram: 'https://pub.test/i' };
    show({ contentType: 'event', placements: ['feed'], ctaLinks });

    expect(screen.getByLabelText('Link (optional)')).toHaveValue('https://pub.test/f');
    expect(screen.getByText(/their own links/)).toBeInTheDocument();
    expect(held.form.getValues('ctaLinks')).toEqual(ctaLinks);
  });
});
