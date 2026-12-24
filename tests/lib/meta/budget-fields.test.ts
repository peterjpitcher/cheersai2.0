import { afterEach, describe, expect, it, vi } from 'vitest';

import { readMetaBudget } from '@/lib/meta/marketing';

/** What each object type will answer; Meta rejects a request that names any other field. */
const FIELDS: Record<string, string[]> = {
  campaign: ['daily_budget', 'lifetime_budget', 'stop_time'],
  adset: ['daily_budget', 'lifetime_budget', 'end_time'],
};

function graph(type: keyof typeof FIELDS) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const asked = new URL(url).searchParams.get('fields')!.split(',');
    const unknown = asked.find((field) => !FIELDS[type]!.includes(field));
    if (unknown) {
      return new Response(JSON.stringify({ error: { message: `Tried accessing nonexisting field (${unknown})`, code: 100 } }), { status: 400 });
    }
    return new Response(JSON.stringify({ lifetime_budget: '5000', [type === 'campaign' ? 'stop_time' : 'end_time']: '2999-01-02T00:00:00+0000' }));
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe('readMetaBudget', () => {
  it.each(['campaign', 'adset'] as const)('asks a %s only for fields it has', async (type) => {
    graph(type);

    await expect(readMetaBudget('1', 'token', type)).resolves.toMatchObject({
      lifetimeBudgetMinor: 5000,
      endTime: '2999-01-02T00:00:00+0000',
    });
  });
});
