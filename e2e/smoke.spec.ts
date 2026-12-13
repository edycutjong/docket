// Every public page loads with no keys, no wallet and no session; attribution present; no console errors.
import { expect, test } from '@playwright/test';

const PAGES = ['/', '/about', '/judge', '/withheld', '/integrations/verify', '/my', '/architecture.html'];

for (const p of PAGES) {
  test(`${p} loads with no credentials and no console errors`, async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));
    const r = await page.goto(p, { waitUntil: 'load' });
    expect(r?.status(), p).toBe(200);
    await expect(page.locator('h1').first()).toBeVisible();
    if (p !== '/architecture.html') await expect(page.getByText('Data by CoinGecko API').first()).toBeAttached();
    expect(errors, errors.join('\n')).toEqual([]);
  });
}

test('unknown filing answers 404, not a crash', async ({ request }) => {
  const r = await request.get('/f/DKT-2099-999999');
  expect(r.status()).toBe(404);
});
