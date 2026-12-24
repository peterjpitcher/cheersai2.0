// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ToastProvider } from '@/components/providers/toast-provider';

import { BrandVoiceForm } from './brand-voice-form';
import { ManagementConnectionForm } from './management-connection-form';
import { PostingDefaultsForm } from './posting-defaults-form';

vi.mock('@/app/(app)/settings/actions', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

afterEach(cleanup);

/** Fields a screen reader would read with no name. */
function unnamed(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll<HTMLInputElement>('input:not([type="hidden"]), select, textarea'))
    .filter((field) => !field.labels?.length && !field.getAttribute('aria-label'))
    .map((field) => field.getAttribute('name') ?? field.outerHTML);
}

const data = {
  toneFormal: 0.5,
  tonePlayful: 0.5,
  keyPhrases: [],
  bannedTopics: [],
  bannedPhrases: [],
  defaultHashtags: [],
  defaultEmojis: [],
  notifications: {},
} as never;

describe('settings forms', () => {
  it.each([
    ['brand voice', <BrandVoiceForm key="v" data={data} />],
    ['posting defaults', <PostingDefaultsForm key="d" data={data} />],
    ['management connection', <ManagementConnectionForm key="m" data={{ baseUrl: '', enabled: false, hasApiKey: false } as never} />],
  ])('name every field on %s', (_name, form) => {
    const { container } = render(<ToastProvider>{form}</ToastProvider>);
    expect(container.querySelectorAll('input, select, textarea').length).toBeGreaterThan(0);
    expect(unnamed(container)).toEqual([]);
  });
});
