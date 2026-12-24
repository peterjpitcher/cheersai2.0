/**
 * The main screens at phone width: an automated accessibility pass (axe), one
 * heading, a title, the skip link, no sideways scroll, controls big enough to
 * tap and fields that do not zoom. Same local stack as owner.spec.ts.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { createClient } from '@supabase/supabase-js';
import { expect, test, type Page } from '@playwright/test';

import { seedOwner } from '../support/seed';

test.describe.configure({ mode: 'serial' });

const axeSource = readFileSync(createRequire(__filename).resolve('axe-core/axe.min.js'), 'utf8');

const SCREENS = [
  '/planner',
  '/create',
  '/library',
  '/connections',
  '/campaigns',
  '/analytics',
  '/settings',
  '/planner/notifications',
];

let page: Page;

test.beforeAll(async ({ browser }) => {
  const owner = await seedOwner(randomBytes(4).toString('hex'));
  // Paid ads are a per-brand switch; on, so the campaigns screen exists.
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '', process.env.SUPABASE_SERVICE_ROLE_KEY ?? '', {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await db.from('accounts').update({ paid_ads_enabled: true }).eq('id', owner.accountId);
  if (error) throw new Error(`Could not switch paid ads on: ${error.message}`);

  page = await browser.newPage();
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (['localhost', '127.0.0.1'].includes(url.hostname) || ['data:', 'blob:'].includes(url.protocol)) {
      await route.fallback();
      return;
    }
    await route.abort();
  });
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(owner.email);
  await page.getByLabel('Password', { exact: true }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL((url) => !url.pathname.includes('login'));
});

test.afterAll(async () => {
  await page?.close();
});

interface Violation {
  id: string;
  impact: string | null;
  nodes: { target: string[] }[];
}

async function seriousViolations(): Promise<string[]> {
  // Evaluated rather than added as a script tag, which the security policy would refuse.
  await page.evaluate(axeSource);
  const violations = await page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: () => Promise<{ violations: Violation[] }> } }).axe;
    return (await axe.run()).violations;
  });
  return violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`);
}

/** Controls a finger would struggle with, and fields iOS would zoom in on. */
function smallControls(): Promise<string[]> {
  return page.evaluate(() => {
    const controls = document.querySelectorAll<HTMLElement>(
      'button, [role="button"], select, textarea, input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"])',
    );
    return Array.from(controls)
      .filter((control) => control.checkVisibility({ visibilityProperty: true }))
      .filter((control) => control.getAttribute('role') !== 'switch' && !control.closest('.sr-only, nextjs-portal'))
      .flatMap((control) => {
        const name = control.getAttribute('aria-label') ?? control.textContent?.trim().slice(0, 40) ?? control.tagName;
        const faults: string[] = [];
        if (control.getBoundingClientRect().height < 43.5) faults.push(`${name}: under 44px high`);
        if (/INPUT|SELECT|TEXTAREA/.test(control.tagName) && parseFloat(getComputedStyle(control).fontSize) < 16) {
          faults.push(`${name}: text under 16px`);
        }
        return faults;
      });
  });
}

for (const path of SCREENS) {
  test(`${path} is usable by everyone on a phone`, async () => {
    await page.goto(path);
    await page.waitForLoadState('networkidle');

    await expect(page).toHaveTitle(/\| Cheers$/);
    await expect(page.locator('h1')).toHaveCount(1);
    const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(extra, 'sideways scroll').toBeLessThanOrEqual(0);
    expect(await smallControls()).toEqual([]);
    expect(await seriousViolations()).toEqual([]);

    // The first stop for a keyboard goes straight to the page.
    await page.locator('body').focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('main')).toBeFocused();
  });
}

test('the phone navigation names the brand and reaches every screen', async () => {
  await page.goto('/planner');
  await expect(page.getByRole('banner').getByText(/Journey Arms/)).toBeVisible();
  await page.getByRole('button', { name: 'More navigation options' }).click();
  for (const name of ['Campaigns', 'Analytics', 'Link in bio', 'Settings']) {
    await expect(page.getByRole('menuitem', { name })).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'More navigation options' })).toBeFocused();
});
