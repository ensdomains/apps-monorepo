import { defineConfig } from '@playwright/test'
import { baseConfig } from '../../playwright.config.base.js'

/**
 * API-only project, like `../metadata`: specs use the `request` fixture
 * against the locally-run avatar upload worker (service `avatar-worker` in
 * `../../infra/docker-compose.yml`, `--profile avatar-worker`), so no browser
 * is launched. Chain setup shares the Anvil fork with every other project;
 * each test runs inside `withChainSnapshot`.
 */
export default defineConfig({
  ...baseConfig,
  testDir: './tests',
  projects: [
    {
      name: 'avatar-worker-e2e',
      testMatch: /\.spec\.ts$/,
    },
  ],
})
