import { describe, expect, it, vi } from 'vitest';

import type { GooglePostsDeps } from '@/lib/google-posts/deps';
import { writeGoogleWordings } from '@/lib/google-posts/wording';

describe('the wording job when the venue name cannot be read', () => {
  it('logs the cause', async () => {
    const logged: string[] = [];
    vi.spyOn(console, 'warn').mockImplementation((...args) => void logged.push(args.join(' ')));
    const posts: Record<string, unknown> = { limit: async () => ({ data: [{ id: 'post-1' }], error: null }) };
    for (const method of ['select', 'eq', 'is', 'order']) posts[method] = () => posts;
    const accounts: Record<string, unknown> = { maybeSingle: async () => ({ data: null, error: { message: 'read timed out' } }) };
    for (const method of ['select', 'eq']) accounts[method] = () => accounts;
    const deps = { db: { from: (table: string) => (table === 'gbp_posts' ? posts : accounts) }, writeWording: vi.fn() };

    const summary = await writeGoogleWordings(deps as unknown as GooglePostsDeps, { accountId: 'account-1' } as never, { deadline: 0 });

    expect(summary.errors).toBe(1);
    expect(logged.join('\n')).toContain('read timed out');
  });
});
