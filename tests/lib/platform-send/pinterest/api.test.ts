import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  PINTEREST_MAX_BOARDS,
  PINTEREST_SANDBOX_API_BASE_URL,
  deletePinterestPin,
  getPinterestUserAccount,
  listPinterestBoards,
} from '@/lib/platform-send/pinterest/api';

import { jsonResponse } from '../../connections/pinterest-test-db';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const board = (id: number, privacy = 'PUBLIC') => ({ id: String(id), name: `Board ${id}`, privacy });

describe('listPinterestBoards', () => {
  it('follows the bookmark, past empty pages, and leaves out secret boards', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ items: [board(1), board(2, 'SECRET')], bookmark: 'next' }))
      .mockResolvedValueOnce(jsonResponse({ items: [], bookmark: 'again' }))
      .mockResolvedValueOnce(jsonResponse({ items: [board(3, 'PROTECTED')], bookmark: null }));

    const result = await listPinterestBoards('token');

    expect(result.boards.map((entry) => entry.id)).toEqual(['1', '3']);
    expect(result.incomplete).toBe(false);
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      'https://api.pinterest.com/v5/boards?page_size=250',
      'https://api.pinterest.com/v5/boards?page_size=250&bookmark=next',
      'https://api.pinterest.com/v5/boards?page_size=250&bookmark=again',
    ]);
  });

  it('stops at the cap', async () => {
    let next = 0;
    fetchMock.mockImplementation(async () =>
      jsonResponse({ items: Array.from({ length: 250 }, () => board((next += 1))), bookmark: 'more' }),
    );
    const result = await listPinterestBoards('token');
    expect(result.boards).toHaveLength(PINTEREST_MAX_BOARDS);
    expect(result.incomplete).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('gives up on endless empty pages', async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ items: [], bookmark: 'more' }));
    await expect(listPinterestBoards('token')).resolves.toEqual({ boards: [], incomplete: true });
    expect(fetchMock).toHaveBeenCalledTimes(20);
  });
});

describe('other calls', () => {
  it('reads the account on the sandbox host', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: '9', username: 'pao', account_type: 'BUSINESS' }));
    await expect(getPinterestUserAccount('token', { apiBaseUrl: PINTEREST_SANDBOX_API_BASE_URL })).resolves.toEqual({
      id: '9',
      username: 'pao',
      accountType: 'BUSINESS',
    });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api-sandbox.pinterest.com/v5/user_account');
  });

  it('deletes a pin and refuses an id that is not digits', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(null, 204));
    await expect(deletePinterestPin('token', '123')).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[0]).toMatchObject(['https://api.pinterest.com/v5/pins/123', { method: 'DELETE' }]);
    await expect(deletePinterestPin('token', '../boards')).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
