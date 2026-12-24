import { existsSync } from 'node:fs';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { RouteError } from '@/components/layout/route-states';

const AREAS = ['', 'planner', 'create', 'library', 'settings', 'connections', 'tournaments', 'analytics', 'admin', 'link-in-bio', 'dashboard', 'campaigns'];

describe('route screens', () => {
  it.each(AREAS)('the app area "%s" has a loading and an error screen', (area) => {
    const dir = `src/app/(app)/${area}`;
    expect(existsSync(`${dir}/loading.tsx`)).toBe(true);
    expect(existsSync(`${dir}/error.tsx`)).toBe(true);
  });

  it('has root and public link page not-found screens', () => {
    for (const file of ['src/app/error.tsx', 'src/app/not-found.tsx', 'src/app/(app)/not-found.tsx', 'src/app/(public)/l/[slug]/not-found.tsx']) {
      expect(existsSync(file), file).toBe(true);
    }
  });

  it('offers Try again with a control big enough for a thumb', () => {
    const html = renderToStaticMarkup(createElement(RouteError, { error: new Error('x'), reset: () => {}, title: 'Could not load' }));
    expect(html).toContain('Try again');
    expect(html).toContain('min-h-11');
    expect(html).not.toContain('>x<');
  });
});
