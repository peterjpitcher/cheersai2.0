import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config';
import { securityHeaders } from '../src/lib/security/headers';

// Sentry is added without the build plugin, tunnel route or any packaging change: a recent outage came
// from the packaging settings, so they are held by tests/next-config-satori.test.ts and not touched here.
describe('next.config Sentry settings', () => {
  it('should build in only the two labels, and add no Sentry build option', () => {
    expect(Object.keys(nextConfig.env ?? {}).sort()).toEqual(['NEXT_PUBLIC_SENTRY_ENVIRONMENT', 'NEXT_PUBLIC_SENTRY_RELEASE']);
    expect(Object.keys(nextConfig).filter((key) => /sentry|tunnel/i.test(key))).toEqual([]);
  });

  it('should not let the browser reach Sentry directly: reports go through /api/monitoring', () => {
    const policy = securityHeaders.flatMap((entry) => entry.headers).find((header) => header.key === 'Content-Security-Policy');
    expect(policy?.value).not.toMatch(/sentry/i);
  });
});
