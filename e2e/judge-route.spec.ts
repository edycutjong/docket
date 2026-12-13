// /judge must answer with no cookies and no auth, carry the one-sentence claim, the keyless verify command and live numbers.
import { expect, test } from '@playwright/test';

test('/judge is reachable with no credentials and states the claim', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: undefined });
  const page = await ctx.newPage();
  const r = await page.goto('/judge');
  expect(r?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('files a numbered report');
  await expect(page.locator('#verify-cmd')).toContainText('verify_filing.ts check');
  await expect(page.locator('[data-live="filings"]')).toHaveText(/^\d[\d,]*$/);
  await ctx.close();
});
