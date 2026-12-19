import { matchesGlob } from 'node:path'

/**
 * Test kinds: tests, end-to-end tests, their helpers and fixtures, mocks and
 * stories. The list is the root biome.jsonc's override where rules warn, each
 * glob starting with **\/ so it matches in any checkout, and then the folders
 * that hold only test support: manual mocks, test folders and Storybook's
 * settings. The agent Biome config repeats it (test/config.test.ts keeps them
 * equal).
 */
export const TEST_LIKE_GLOBS: ReadonlyArray<string> = [
  '**/*.test.*',
  '**/*.spec.*',
  '**/e2e/**',
  '**/*.stories.tsx',
  '**/*.mock.ts',
  '**/*.mocks.ts',
  '**/MOCK.ts',
  '**/test-utils/**',
  '**/test-utils.tsx',
  '**/_fixtures/**',
  '**/*.fixture.ts',
  '**/*.test-d.ts',
  '**/test-db.setup.ts',
  '**/__mocks__/**',
  '**/__tests__/**',
  '**/.storybook/**',
]

export const isTestLike = (path: string): boolean =>
  TEST_LIKE_GLOBS.some((glob) => matchesGlob(path, glob))
