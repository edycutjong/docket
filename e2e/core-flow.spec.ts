// The core journey: open a filing → its cited figure links to the stored CoinGecko call → the in-browser verify page runs.
import { expect, test } from '@playwright/test';

test('a cited figure on a filing opens the stored call it was read from', async ({ page }) => {
  await page.goto('/');
  const first = page.locator('a[href^="/f/DKT-"]').first();
  await expect(first).toBeVisible();
  await first.click();
  await expect(page).toHaveURL(/\/f\/DKT-\d{4}-\d{6}$/);
  const cited = page.locator('a[href^="/c/c_"]').first();
  await expect(cited).toBeVisible();
  await cited.click();
  await expect(page).toHaveURL(/\/c\/c_[0-9A-Z]+/);
  await expect(page.getByText('Data by CoinGecko API').first()).toBeAttached();
});

test('the verify page recomputes the filing hash in the browser', async ({ page }) => {
  await page.goto('/');
  const href = await page.locator('a[href^="/f/DKT-"]').first().getAttribute('href');
  await page.goto(href!.replace('/f/', '/verify/'));
  await expect(page.locator('h1')).toBeVisible();
  await expect(page.getByText(/filing hash/i).first()).toBeVisible();
});
