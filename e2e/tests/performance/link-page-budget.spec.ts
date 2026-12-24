/**
 * Weight, speed and thumb budget for the public link in bio page, at phone
 * width on a throttled 4G connection.
 *
 * Needs a local production build (npm run build, npx next start) and
 * LINK_PAGE_SLUG naming a published page in that database. The server needs
 * MANAGEMENT_ARTWORK_ORIGINS to list the host the event pictures come from, or
 * they are not resized. BASE_URL points the run at another address. Taps are
 * answered here, so nothing is counted.
 *
 *   LINK_PAGE_SLUG=your-venue npx playwright test e2e/tests/performance
 */
import { expect, test, type Page } from '@playwright/test';

const SLUG = process.env.LINK_PAGE_SLUG;
const WEIGHT_LIMIT_BYTES = 600_000;
const FIRST_PICTURE_LIMIT_MS = 2_500;
const MIN_TARGET_PX = 44;
// 4 Mbit/s each way with 150 ms delay.
const FOUR_G = { offline: false, latency: 150, downloadThroughput: 500_000, uploadThroughput: 500_000 };

// The default headless browser names itself as one, which the page does not count.
test.use({
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 360.0',
});

async function open(page: Page): Promise<{ bytes: () => number; taps: string[] }> {
  const taps: string[] = [];
  await page.route('**/api/link-page/track', async (route) => {
    taps.push(route.request().postData() ?? '');
    await route.fulfill({ status: 204 });
  });

  const client = await page.context().newCDPSession(page);
  await client.send('Network.enable');
  await client.send('Network.setCacheDisabled', { cacheDisabled: true });
  await client.send('Network.emulateNetworkConditions', FOUR_G);
  let total = 0;
  client.on('Network.loadingFinished', (event) => {
    total += event.encodedDataLength;
  });

  await page.addInitScript(() => {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        (window as unknown as { largestPaint: number }).largestPaint = entry.startTime;
      }
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  });

  const response = await page.goto(`/l/${SLUG}`, { waitUntil: 'load' });
  expect(response?.status()).toBe(200);
  await page.waitForLoadState('networkidle');
  return { bytes: () => total, taps };
}

test.describe('link in bio page on a phone', () => {
  test.skip(!SLUG, 'Set LINK_PAGE_SLUG to a published page');

  test('is light and shows its largest content quickly', async ({ page }) => {
    const { bytes } = await open(page);
    // Scroll through, so pictures that load late are weighed too.
    for (let step = 0; step < 8; step += 1) await page.mouse.wheel(0, 700);
    await page.waitForLoadState('networkidle');

    const largestPaint = await page.evaluate(() => (window as unknown as { largestPaint: number }).largestPaint);
    expect(largestPaint).toBeLessThan(FIRST_PICTURE_LIMIT_MS);
    // The largest content may be text, so the first picture is timed on its own.
    const firstPicture = await page.evaluate(() => {
      const first = document.querySelector<HTMLImageElement>('main img');
      const entry = first ? performance.getEntriesByName(first.currentSrc)[0] : undefined;
      return entry ? (entry as PerformanceResourceTiming).responseEnd : null;
    });
    if (firstPicture !== null) expect(firstPicture).toBeLessThan(FIRST_PICTURE_LIMIT_MS);
    expect(bytes()).toBeLessThan(WEIGHT_LIMIT_BYTES);

    for (const image of await page.locator('main img').all()) {
      await image.scrollIntoViewIfNeeded();
      expect(await image.evaluate((node: HTMLImageElement) => node.complete && node.naturalWidth > 0)).toBe(true);
    }
  });

  test('answers 404 for a page that does not exist', async ({ page }) => {
    const response = await page.goto('/l/no-such-venue-page');
    expect(response?.status()).toBe(404);
  });

  test('puts booking first, fits the screen and can be tapped', async ({ page }) => {
    const { taps } = await open(page);

    await expect(page.locator('main a').first()).toContainText('Book a table');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    for (const target of await page.locator('a:visible, summary:visible').all()) {
      const box = await target.boundingBox();
      expect(box?.height ?? 0, await target.innerText()).toBeGreaterThanOrEqual(MIN_TARGET_PX);
    }

    // Keep the tap from leaving the page; it is still counted.
    await page.evaluate(() => document.addEventListener('click', (event) => event.preventDefault()));
    await page.locator('main a').first().tap();
    await expect.poll(() => taps.some((body) => body.includes('"kind":"book"'))).toBe(true);
    expect(taps.some((body) => body.includes('"type":"view"'))).toBe(true);
  });
});
