import { resolve } from 'node:path'
import { defineConfig } from '@playwright/test'

const {
  VERIFY_APP: app,
  VERIFY_PORT: port,
  VERIFY_SESSION: session,
  VERIFY_CHECK_ID: check,
} = process.env
if (
  (app !== 'manager' && app !== 'explorer') ||
  !port ||
  !/^\d+$/.test(port) ||
  !session ||
  !/^[\w-]+$/.test(session) ||
  !check ||
  !/^[a-f0-9-]{36}$/.test(check)
) {
  throw new Error('Use pnpm verify check <session>')
}
const isManager = app === 'manager'
export default defineConfig({
  testDir: '.',
  testMatch: ['search.spec.ts', `**/${app}/*.spec.ts`],
  // Run the two viewports together without parallelizing files within a viewport.
  workers: 2,
  retries: 0,
  reporter: 'list',
  outputDir: resolve('.verify', app, session, 'checks', check),
  use: {
    baseURL: `http://${isManager ? '127.0.0.1' : 'localhost'}:${port}`,
    screenshot: 'only-on-failure',
    timezoneId: 'UTC',
    locale: 'en-US',
    serviceWorkers: 'block',
    launchOptions: {
      executablePath: isManager
        ? undefined
        : process.env.VERIFY_EXPLORER_CHROMIUM,
    },
  },
  projects: [
    {
      name: 'desktop',
      workers: 1,
      testIgnore: 'link-previews.spec.ts',
      use: {
        viewport: isManager
          ? { width: 1440, height: 900 }
          : { width: 1280, height: 800 },
      },
    },
    {
      name: 'mobile',
      workers: 1,
      testIgnore: 'link-previews.spec.ts',
      use: {
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
    { name: 'worker', testMatch: '**/explorer/link-previews.spec.ts' },
  ],
})
