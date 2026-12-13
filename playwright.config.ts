// Browser tests. Default target: the in-memory FIXTURE ledger (scripts/fixture_server.ts) — no keys, no network.
// Point them at the live product instead with E2E_BASE_URL=https://docket.edycu.dev (read-only pages only; no admit).
// @playwright/test is installed by CI with --no-save so the production lockfile (and the live worker) never changes for it.
import { defineConfig, devices } from '@playwright/test';

const external = process.env.E2E_BASE_URL;
export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: external ?? 'http://127.0.0.1:3199', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: external
    ? undefined
    : { command: 'npx tsx scripts/fixture_server.ts', url: 'http://127.0.0.1:3199/healthz', env: { PORT: '3199' }, reuseExistingServer: !process.env.CI, timeout: 60_000 },
});
