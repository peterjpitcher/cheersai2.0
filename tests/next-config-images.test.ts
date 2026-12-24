import { describe, expect, it } from 'vitest';

import { supabaseImagePatterns } from '@/lib/security/image-hosts';

describe('image optimiser hosts', () => {
  it("allows the project's own storage objects and nothing wider", () => {
    expect(supabaseImagePatterns('https://abc.supabase.co')).toEqual([
      { protocol: 'https', hostname: 'abc.supabase.co', port: '', pathname: '/storage/v1/object/**' },
    ]);
  });

  it('still builds with a placeholder, a missing or an unusable address', () => {
    expect(supabaseImagePatterns('https://placeholder.supabase.co')[0]?.hostname).toBe('placeholder.supabase.co');
    for (const value of [undefined, '', 'your-project-url']) expect(supabaseImagePatterns(value)).toEqual([]);
  });
});
