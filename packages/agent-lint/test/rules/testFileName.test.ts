import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { testFileName } from '../../rules/testFileName.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const ruleTester = new RuleTester({
  languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
})

const fromVitest = "import { describe, expect, it, test } from 'vitest'\n"
const suite =
  "describe('flow', () => {\n  it('adds', () => {\n    expect(1 + 1).toBe(2)\n  })\n})\n"

const inFile = (filename: string, code: string) => ({ filename, code })

const reported = (filename: string, code: string, name: string, line = 2) => ({
  filename,
  code,
  errors: [{ messageId: 'testFileName' as const, data: { name }, line }],
})

ruleTester.run('test-file-name', testFileName, {
  valid: [
    // Test files, type tests and benchmarks.
    inFile('src/flow.test.ts', `${fromVitest}${suite}`),
    inFile('src/Card.test.tsx', `${fromVitest}${suite}`),
    inFile('src/flow.helpers.test.ts', `${fromVitest}${suite}`),
    inFile(
      'src/types.test-d.ts',
      "import { expectTypeOf, test } from 'vitest'\ntest('types', () => {\n  expectTypeOf(1).toBeNumber()\n})\n",
    ),
    inFile(
      'src/types.spec-d.ts',
      "import { expectTypeOf, test } from 'vitest'\ntest('types', () => {\n  expectTypeOf(1).toBeNumber()\n})\n",
    ),
    inFile(
      'src/parse.benchmark.ts',
      "import { bench, describe } from 'vitest'\ndescribe('parse', () => {\n  bench('parses', () => {})\n})\n",
    ),
    inFile(
      'src/sort.bench.ts',
      "import { bench, describe } from 'vitest'\ndescribe('sort', () => {\n  bench('sorts', () => {})\n})\n",
    ),
    // Playwright's test, from the package or a fixtures file.
    inFile(
      'e2e/tests/flow.spec.ts',
      "import { expect, test } from '@playwright/test'\ntest.describe('flow', () => {\n  test('opens', async ({ page }) => {\n    await expect(page).toHaveTitle('ENS')\n  })\n})\ntest('loads', async ({ page }) => {\n  await page.goto('/')\n})\n",
    ),
    inFile(
      'e2e/tests/name.spec.ts',
      "import { test } from '../fixtures'\ntest('shows a name', async ({ page }) => {\n  await page.goto('/name')\n})\n",
    ),
    // node:test and a name the file declares itself.
    inFile(
      'scripts/check.ts',
      "import { describe, it } from 'node:test'\ndescribe('check', () => {\n  it('runs', () => {})\n})\n",
    ),
    inFile(
      'src/runner.ts',
      'const test = (label: string, run: () => void) => run()\ntest("runs", () => {})\n',
    ),
    // A shared suite helper: the suite runs only where a test file calls it.
    inFile(
      'src/test-utils/sharedSuite.ts',
      `${fromVitest}export const runSharedSuite = (label: string) => {\n  describe(label, () => {\n    it('adds', () => {\n      expect(1 + 1).toBe(2)\n    })\n  })\n}\n`,
    ),
    // A setup file: hooks and mocks, no suite.
    inFile(
      'src/test-utils/setup.ts',
      "import { afterEach, beforeEach, vi } from 'vitest'\nbeforeEach(() => {\n  vi.useFakeTimers()\n})\nafterEach(() => {\n  vi.useRealTimers()\n})\n",
    ),
    inFile(
      'src/test-utils/setup.ts',
      'beforeEach(() => {\n  vi.restoreAllMocks()\n})\nexpect.extend({})\n',
    ),
    // A fixture made with test.extend sits in a declaration.
    inFile(
      'src/test-utils/fixtures.ts',
      "import { test } from 'vitest'\nexport const withName = test.extend<{ name: string }>({ name: 'alice.eth' })\n",
    ),
    // Calls on test that are not a test: test.extend, test.describe.
    inFile(
      'src/test-utils/fixtures.ts',
      "import { test } from 'vitest'\ntest.extend({})\n",
    ),
    // Another Vitest export under a suite name.
    inFile('src/helpers.ts', "import { expect as it } from 'vitest'\nit(1)\n"),
    // A type-only import does not run anything.
    inFile(
      'src/helpers.ts',
      "import type { test } from 'vitest'\nexport type Test = typeof test\n",
    ),
    // Not a .ts or .tsx file.
    inFile('scripts/check.mjs', suite),
    // A suite behind a condition is not a module-level statement.
    inFile(
      'src/flow.ts',
      `${fromVitest}if (import.meta.vitest) {\n${suite}}\n`,
    ),
  ],
  invalid: [
    reported('src/flow.spec.ts', `${fromVitest}${suite}`, 'flow.test.ts'),
    // A global, as globals: true provides.
    reported('src/flow.spec.ts', suite, 'flow.test.ts', 1),
    reported('src/flow.ts', `${fromVitest}${suite}`, 'flow.test.ts'),
    reported(
      'src/__tests__/Card.tsx',
      `${fromVitest}${suite}`,
      'Card.test.tsx',
    ),
    // Names that only look like a test, type test or benchmark name.
    reported('src/mybench.ts', `${fromVitest}${suite}`, 'mybench.test.ts'),
    reported('src/contest.ts', `${fromVitest}${suite}`, 'contest.test.ts'),
    // Bare it and test, and an alias of Vitest's test.
    reported(
      'src/flow.ts',
      "import { it } from 'vitest'\nit('adds', () => {})\n",
      'flow.test.ts',
    ),
    reported('src/flow.ts', "test('adds', () => {})\n", 'flow.test.ts', 1),
    reported(
      'src/flow.ts',
      "import { test as check } from 'vitest'\ncheck('adds', () => {})\n",
      'flow.test.ts',
    ),
    // Modifier chains.
    reported(
      'src/flow.ts',
      'describe.skip("flow", () => {})\n',
      'flow.test.ts',
      1,
    ),
    reported('src/flow.ts', 'it.only("adds", () => {})\n', 'flow.test.ts', 1),
    reported('src/flow.ts', 'it.todo("adds")\n', 'flow.test.ts', 1),
    reported(
      'src/flow.ts',
      'test.concurrent.each([1, 2])("adds %i", () => {})\n',
      'flow.test.ts',
      1,
    ),
    reported(
      'src/flow.ts',
      'describe.each([1, 2])("case %i", () => {})\n',
      'flow.test.ts',
      1,
    ),
    reported(
      'src/flow.ts',
      'it.skipIf(true)("adds", () => {})\n',
      'flow.test.ts',
      1,
    ),
    reported(
      'src/flow.ts',
      'it.runIf(false)("adds", () => {})\n',
      'flow.test.ts',
      1,
    ),
    reported('src/flow.ts', 'it.fails("adds", () => {})\n', 'flow.test.ts', 1),
    // One finding per file, on the first suite.
    reported('src/flow.ts', `${fromVitest}${suite}${suite}`, 'flow.test.ts'),
  ],
})
