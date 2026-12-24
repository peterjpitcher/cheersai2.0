import { randomBytes } from 'node:crypto';

import { expect, test, type Page } from '@playwright/test';
import { DateTime } from 'luxon';

import { seedOwner, type SeededOwner } from '../support/seed';

// Each journey carries on from the one before.
test.describe.configure({ mode: 'serial' });

const run = randomBytes(4).toString('hex');
const title = `Journey post ${run}`;
const caption = `Journey caption ${run}. Come and see us.`;
const editedCaption = `Edited journey caption ${run}. Come and see us.`;
// A few days ahead, so the post is never due while the run is going.
const day = DateTime.now().setZone('Europe/London').plus({ days: 3 });
const plannerUrl = `/planner?view=list&month=${day.toFormat('yyyy-MM')}`;

let owner: SeededOwner;
let page: Page;
/** Anything the browser asked for that is not on this machine. */
const outsideRequests: string[] = [];

test.beforeAll(async ({ browser }) => {
  owner = await seedOwner(run);
  page = await browser.newPage();
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (['localhost', '127.0.0.1'].includes(url.hostname) || ['data:', 'blob:'].includes(url.protocol)) {
      await route.fallback();
      return;
    }
    outsideRequests.push(url.origin);
    await route.abort();
  });
  // Writing the words is the one step that would reach an AI service.
  await page.route('**/api/create/generate', async (route) => {
    await route.fulfill({
      json: {
        data: {
          copy: {
            facebook: { body: caption, cta_text: null, hashtags: null },
            instagram: { body: caption, hashtags: null, link_in_bio_line: null },
          },
          warnings: [],
        },
      },
    });
  });
});

test.afterAll(async () => {
  await page?.close();
});

test.afterEach(() => {
  expect(outsideRequests, 'the browser asked for something outside this machine').toEqual([]);
});

async function expectNoSidewaysScroll(): Promise<void> {
  // Before its styles arrive a page is not laid out, and nobody sees it.
  await page.waitForLoadState('load');
  const extra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(extra, `sideways scroll on ${new URL(page.url()).pathname}`).toBeLessThanOrEqual(0);
}

const postRow = () => page.getByTestId('post-row').filter({ hasText: run });

test('an owner can sign in, and nobody else reaches the planner', async () => {
  await page.goto('/planner');
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expectNoSidewaysScroll();

  await page.getByLabel('Email', { exact: true }).fill(owner.email);
  await page.getByLabel('Password', { exact: true }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL((url) => !url.pathname.includes('login'));

  await page.goto(plannerUrl);
  await expect(page).toHaveURL(/\/planner/);
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toHaveCount(0);
  await expectNoSidewaysScroll();
});

test('an owner can create and schedule a post', async () => {
  await page.goto(`/create?date=${day.toISODate()}`);
  await page.getByLabel(/^Title/).fill(title);
  await page.getByLabel('Brief / prompt').fill('A quiet test post.');
  // Facebook only: an Instagram post would need a picture.
  await page.locator('label').filter({ hasText: 'Instagram' }).click();
  await expect(page.getByRole('checkbox', { name: /Instagram/ })).not.toBeChecked();
  await expectNoSidewaysScroll();

  const next = page.getByRole('button', { name: 'Next', exact: true });
  await next.click();
  await expect(page).toHaveURL(/draft=/);
  await expectNoSidewaysScroll();
  await next.click();
  await expect(page.getByRole('radiogroup', { name: 'Publish mode' })).toBeVisible();
  await expectNoSidewaysScroll();
  await next.click();

  await page.getByRole('button', { name: 'Generate Content' }).click();
  await page.getByRole('button', { name: 'Approve this post' }).click();
  await expectNoSidewaysScroll();
  await page.getByRole('button', { name: 'Schedule approved (1)' }).click();
  await page.waitForURL(/\/planner/);
});

test('the post shows in the planner', async () => {
  await page.goto(plannerUrl);
  await expect(postRow()).toHaveCount(1);
  await expectNoSidewaysScroll();
});

test('an owner can change the words of the post', async () => {
  await page.goto(plannerUrl);
  await postRow().click();
  await page.getByRole('button', { name: 'Edit caption' }).click();
  await page.getByRole('textbox', { name: 'Caption', exact: true }).fill(editedCaption);
  await expectNoSidewaysScroll();
  await page.getByRole('button', { name: 'Save caption' }).click();
  // The button changes its name while it saves; the edit is over once it can be started again.
  await expect(page.getByRole('button', { name: 'Edit caption' })).toBeVisible();
  await expect(page.getByRole('dialog').getByText(editedCaption)).toBeVisible();

  // Read back after a reload, so it is what was stored.
  await page.goto(plannerUrl);
  await postRow().click();
  await expect(page.getByRole('dialog').getByText(editedCaption)).toBeVisible();
});

test('an owner can delete the post', async () => {
  await page.goto(plannerUrl);
  await postRow().click();
  await page.getByRole('button', { name: 'Delete post' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByText('Post moved to trash').first()).toBeVisible();

  await page.goto(plannerUrl);
  await expect(page.getByText(`No posts in ${day.setLocale('en-GB').toFormat('LLLL')}.`)).toBeVisible();
  await expect(postRow()).toHaveCount(0);

  await page.goto('/planner/trash');
  await expect(page.getByRole('main').getByText(run).first()).toBeVisible();
  await expectNoSidewaysScroll();
});
