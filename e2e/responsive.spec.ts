// No horizontal overflow at phone, tablet and desktop widths on the pages a judge opens first.
import { expect, test } from '@playwright/test';

for (const w of [375, 768, 1440]) {
  for (const p of ['/', '/about', '/judge']) {
    test(`${p} has no horizontal overflow at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: 900 });
      await page.goto(p);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over, `${p} @${w}`).toBeLessThanOrEqual(1);
    });
  }
}
