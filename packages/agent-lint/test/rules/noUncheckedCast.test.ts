import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noUncheckedCast } from '../../rules/noUncheckedCast.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      projectService: true,
      tsconfigRootDir: join(import.meta.dirname, '../rule-fixtures'),
    },
  },
})

ruleTester.run('no-unchecked-cast: a cast from any', noUncheckedCast, {
  valid: [
    // A cast to unknown or to any asserts nothing.
    'declare const loose: any; export const value = loose as unknown',
    'declare const loose: any; export const value = loose as any',
    // The error mapper of fromPromise and its kin stays exempt.
    'declare const fromPromise: <T, E>(p: Promise<T>, map: (e: any) => E) => unknown; class LoadError extends Error {}; export const r = fromPromise(Promise.resolve(1), (e) => e as LoadError)',
    // A value whose type the checker could not resolve.
    "import { missing } from './not-a-module'; export const value = missing as string",
  ],
  invalid: [
    {
      code: 'declare const loose: any; export const text = loose as string',
      errors: [{ messageId: 'narrowing', data: { from: 'any', to: 'string' } }],
    },
    {
      code: 'declare const event: ErrorEvent; export const failure = event.error as Error',
      errors: [{ messageId: 'narrowing' }],
    },
    {
      code: "export const parsed = JSON.parse('{}') as { readonly count: number }",
      errors: [{ messageId: 'narrowing' }],
    },
    {
      code: 'declare const loose: any; export const text = <string>loose',
      errors: [{ messageId: 'narrowing' }],
    },
    // Through any: the second cast is the unchecked one.
    {
      code: 'declare const count: number; export const text = count as any as string',
      errors: [{ messageId: 'narrowing' }],
    },
  ],
})
