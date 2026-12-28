import { defineConfig } from '@playwright/test'

// Each test starts its own server and fake GitHub. Run "npm run e2e", which builds the page first.
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: 2,
  timeout: 20_000,
  use: { trace: 'retain-on-failure' },
})
