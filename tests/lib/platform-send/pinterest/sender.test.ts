import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ReconnectNeededError } from '@/lib/platform-send/errors';
import { createPinterestSender } from '@/lib/platform-send/pinterest/sender';
import type { SendInput } from '@/lib/platform-send/senders';

import { ACCOUNT, CONNECTION, jsonResponse } from './test-db';

const IMAGE = 'https://storage.example/signed.jpg?token=signed-secret';
const fetchMock = vi.fn();
const refreshAccessToken = vi.fn<() => Promise<string>>();
const getDefaultBoardId = vi.fn<(accountId: string, connectionId: string) => Promise<string | null>>();
const sender = createPinterestSender({ getDefaultBoardId });

beforeEach(() => {
  fetchMock.mockReset();
  refreshAccessToken.mockReset();
  getDefaultBoardId.mockReset().mockResolvedValue('555');
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const input = (overrides: Partial<SendInput> = {}): SendInput => ({
  accountId: ACCOUNT,
  connectionId: CONNECTION,
  accessToken: 'access-token',
  platformAccountId: 'account-1',
  refreshAccessToken,
  body: 'A weekly planner.',
  mediaUrls: [IMAGE],
  options: { pinTitle: 'Planner', pinLink: 'https://planandorganise.co.uk/x', pinBoardId: '123', pinAltText: 'A planner' },
  signal: new AbortController().signal,
  ...overrides,
});

const created = () => jsonResponse({ id: '987' }, 201);
const linked = { pinLink: 'https://planandorganise.co.uk/x' };

describe('sending a pin', () => {
  it.each([[[]], [[IMAGE, IMAGE]]])('fails before any call unless there is exactly one image (%#)', async (mediaUrls) => {
    await expect(sender.send(input({ mediaUrls }))).resolves.toMatchObject({ status: 'failed' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates the pin from the variant options', async () => {
    fetchMock.mockResolvedValueOnce(created());

    await expect(sender.send(input())).resolves.toEqual({
      status: 'sent',
      postId: '987',
      postUrl: 'https://www.pinterest.com/pin/987/',
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.pinterest.com/v5/pins');
    expect(init.headers.Authorization).toBe('Bearer access-token');
    expect(JSON.parse(init.body)).toEqual({
      board_id: '123',
      title: 'Planner',
      description: 'A weekly planner.',
      link: 'https://planandorganise.co.uk/x',
      alt_text: 'A planner',
      media_source: { source_type: 'image_url', url: IMAGE },
    });
    expect(getDefaultBoardId).not.toHaveBeenCalled();
  });

  it('accepts a 200 and falls back to the default board', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: '987' }, 200));
    await expect(sender.send(input({ options: linked }))).resolves.toMatchObject({ status: 'sent' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ board_id: '555' });
  });

  it.each<[string, Partial<SendInput>, string]>([
    ['no image', { mediaUrls: [] }, 'image_missing'],
    ['a long title', { options: { pinBoardId: '1', pinTitle: 'a'.repeat(101) } }, 'too_long'],
    ['a long description', { body: 'a'.repeat(801) }, 'too_long'],
    ['long alt text', { options: { pinBoardId: '1', pinAltText: 'a'.repeat(501) } }, 'too_long'],
    ['a long link', { options: { pinBoardId: '1', pinLink: `https://a.example/${'a'.repeat(2048)}` } }, 'too_long'],
    ['an http link', { options: { pinBoardId: '1', pinLink: 'http://a.example' } }, 'link_not_https'],
    ['no link', { options: { pinBoardId: '1' } }, 'link_missing'],
    ['no words', { body: '  ' }, 'no_content'],
    ['a board that is not an id', { options: { pinBoardId: 'planning' } }, 'board_missing'],
  ])('refuses %s before calling Pinterest', async (_name, overrides, code) => {
    await expect(sender.send(input(overrides))).resolves.toMatchObject({ status: 'failed', code });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('counts an emoji as one character', async () => {
    fetchMock.mockResolvedValueOnce(created());
    const options = { ...linked, pinBoardId: '1', pinTitle: '🎉'.repeat(100) };
    await expect(sender.send(input({ options }))).resolves.toMatchObject({ status: 'sent' });
  });

  it('refuses when there is no board at all, and retries when it cannot be read', async () => {
    getDefaultBoardId.mockResolvedValueOnce(null);
    await expect(sender.send(input({ options: {} }))).resolves.toMatchObject({ status: 'failed', code: 'board_missing' });
    getDefaultBoardId.mockRejectedValueOnce(new Error('db'));
    await expect(sender.send(input({ options: {} }))).resolves.toMatchObject({ status: 'retry' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('when Pinterest refuses', () => {
  it('refreshes once after a 401 and sends with the new token', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 2 }, 401)).mockResolvedValueOnce(created());
    refreshAccessToken.mockResolvedValueOnce('new-token');
    await expect(sender.send(input())).resolves.toMatchObject({ status: 'sent' });
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer new-token');
  });

  it('asks for a reconnect after a second 401', async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ code: 2 }, 401));
    refreshAccessToken.mockResolvedValueOnce('new-token');
    await expect(sender.send(input())).resolves.toMatchObject({ status: 'reconnect' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each<[string, Error, string]>([
    ['the owner must reconnect', new ReconnectNeededError(), 'reconnect'],
    ['a temporary failure', new Error('boom'), 'retry'],
  ])('after a 401, when %s', async (_name, error, status) => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 2 }, 401));
    refreshAccessToken.mockRejectedValueOnce(error);
    await expect(sender.send(input())).resolves.toMatchObject({ status });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['403 PINNER_DATA_ACCESS_DENIED', 'access_denied'],
    ['Not allowed with Trial access', 'trial_access'],
    ['Token is missing a scope', 'missing_scope'],
    ['Nope', 'forbidden'],
  ])('names a 403 saying "%s"', async (message, code) => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 29, message }, 403));
    const result = await sender.send(input());
    expect(result).toMatchObject({ status: 'failed', code });
    expect(JSON.stringify(result)).not.toContain(message);
  });

  it('waits for the rate limit reset after a 429', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 8 }, 429, { 'x-ratelimit-reset': '42' }));
    await expect(sender.send(input())).resolves.toMatchObject({ status: 'retry', retryAfterSeconds: 42 });
  });

  it.each([400, 404])('fails on HTTP %i without repeating the answer', async (status) => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 1, message: `bad ${IMAGE}` }, status));
    const result = await sender.send(input());
    expect(result).toMatchObject({ status: 'failed', code: 'refused' });
    expect(JSON.stringify(result)).not.toContain('signed-secret');
  });
});

describe('when the pin may have been created', () => {
  it.each([408, 500, 502, 503])('is uncertain on HTTP %i', async (status) => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}, status));
    await expect(sender.send(input())).resolves.toMatchObject({ status: 'uncertain' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('is uncertain when no answer arrives or the answer names no pin', async () => {
    fetchMock.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    await expect(sender.send(input())).resolves.toMatchObject({ status: 'uncertain' });
    fetchMock.mockResolvedValueOnce(jsonResponse({}, 201));
    await expect(sender.send(input())).resolves.toMatchObject({ status: 'uncertain' });
  });

  it('retries, sending nothing, when time is already up', async () => {
    await expect(sender.send(input({ signal: AbortSignal.abort() }))).resolves.toMatchObject({ status: 'retry' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
