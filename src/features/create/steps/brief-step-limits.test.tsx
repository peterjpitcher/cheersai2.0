// @vitest-environment jsdom
import { zodResolver } from '@hookform/resolvers/zod';
import { act, cleanup, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { useForm, type FieldValues, type UseFormReturn } from 'react-hook-form';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { contentBriefSubmissionSchema } from '@/features/create/schemas/content-schemas';
import { BriefStep } from '@/features/create/steps/brief-step';

vi.mock('@/components/providers/auth-provider', () => ({ useAuth: () => null }));

afterEach(cleanup);

const held = {} as { form: UseFormReturn<FieldValues> };

function Harness() {
  const form = useForm<FieldValues>({
    resolver: zodResolver(contentBriefSubmissionSchema as never),
    defaultValues: {
      contentType: 'instant_post',
      title: 'Quiz',
      platforms: ['facebook'],
      publishMode: 'now',
      prompt: 'a'.repeat(12_001),
      proofPoints: ['b'.repeat(301)],
    },
  });
  useEffect(() => {
    held.form = form;
  }, [form]);
  return <BriefStep form={form} onContentTypeChange={vi.fn()} />;
}

describe('a brief over its limits', () => {
  it('says so beside each field and opens Advanced Options', async () => {
    render(<Harness />);

    await act(async () => {
      await held.form.trigger();
    });

    expect(screen.getByText('The brief is too long. Keep it under 12000 characters.')).toBeInTheDocument();
    expect(screen.getByText('Keep each proof point under 300 characters.')).toBeInTheDocument();
    expect(screen.getByText('Advanced Options').closest('details')).toHaveAttribute('open');
  });
});
