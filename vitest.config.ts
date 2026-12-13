import { defineConfig } from 'vitest/config';
// unit/property tests live in test/; e2e/ is Playwright's (run with `npx playwright test`)
export default defineConfig({ test: { include: ['test/**/*.test.ts'], coverage: { include: ['src/**'], reportsDirectory: 'coverage' } } });
