import { matchesGlob } from 'node:path'

/**
 * Test kinds: tests, end-to-end tests, their helpers and fixtures, mocks and
 * stories. The list is the root biome.jsonc's override where rules warn, each
 * glob starting with **\/ so it matches in any checkout; the agent Biome config
 * repeats it (test/config.test.ts keeps all three equal).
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
]

export const isTestLike = (path: string): boolean =>
  TEST_LIKE_GLOBS.some((glob) => matchesGlob(path, glob))
