import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { mustUseResult } from '../../rules/mustUseResult.ts'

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

const results = `
import { ok, okAsync, type Result, type ResultAsync } from 'neverthrow'
const run = (): Result<number, Error> => ok(1)
const runAsync = (): ResultAsync<number, Error> => okAsync(1)
declare function handle(result: Result<number, Error>): void
declare function combine(results: ReadonlyArray<Result<number, Error>>): void
declare function show(value: number): void
`

ruleTester.run('must-use-result: a Result bound to a name', mustUseResult, {
  valid: [
    `${results} export const matched = () => { const result = run(); return result.match((n) => n, () => 0) }`,
    `${results} export const checked = () => { const result = run(); if (result.isErr()) return 0; return result.value }`,
    `${results} export const returned = () => { const result = run(); return result }`,
    `${results} export const handed = () => { const result = run(); handle(result) }`,
    `${results} export const combined = () => { const first = run(); combine([first]) }`,
    `${results} export const stored = () => { const result = run(); return { result } }`,
    `${results} export function* composed() { const result = run(); const n = yield* result; return n }`,
    `${results} export const awaited = async () => { const pending = runAsync(); const result = await pending; return result }`,
    `${results} export const chained = () => { const result = run(); return result.map((n) => n + 1) }`,
    `${results} export const fallback = () => { const result = run(); return result.unwrapOr(0) }`,
    // isOk() with a failure branch.
    `${results} export const branches = () => { const result = run(); if (result.isOk()) { return result.value } else { return 0 } }`,
    `${results} export const early = () => { const result = run(); if (result.isOk()) return result.value; return 0 }`,
    `${results} export const negated = () => { const result = run(); if (!result.isOk()) return 0; return result.value }`,
    `${results} export const ternary = () => { const result = run(); return result.isOk() ? result.value : 0 }`,
    `${results} export const both = () => { const result = run(); if (result.isOk() && result.value > 0) { show(result.value) } else { show(0) } }`,
    `${results} export const loop = () => { for (const n of [1]) { const result = run(); if (result.isOk()) continue; show(n) } }`,
    // An isOk() whose value is returned, stored or passed on hands the outcome on.
    `${results} export const peeked = () => { const result = run(); return result.isOk() && result.value }`,
    `${results} export const isValid = () => { const result = run(); return result.isOk() }`,
    `${results} export const stored = () => { const result = run(); const isValid = result.isOk(); if (!isValid) return 0; return result.value }`,
    `${results} export const passed = () => { const result = run(); show(Number(result.isOk())) }`,
    // isOk() alone, with the failure handled by another read.
    `${results} export const split = () => { const result = run(); if (result.isOk()) show(result.value); if (result.isErr()) show(0) }`,
    // Exported: read in other files.
    `${results} export const kept = run()`,
    `${results} let saved = run(); saved = run(); export { saved }`,
    `${results} export const plain = () => { const n = 1; return n }`,
  ],
  invalid: [
    {
      code: `${results} export const dropped = () => { const result = run() }`,
      errors: [{ messageId: 'unhandled', data: { name: 'result' } }],
    },
    {
      code: `${results} export const dropped = () => { const pending = runAsync() }`,
      errors: [{ messageId: 'unhandled', data: { name: 'pending' } }],
    },
    {
      code: `${results} export const compared = () => { const result = run(); return result === undefined }`,
      errors: [{ messageId: 'unhandled' }],
    },
    {
      code: `${results} export const peeked = () => { const result = run(); if (result.isOk()) { show(result.value) } }`,
      errors: [{ messageId: 'okWithoutFailure', data: { name: 'result' } }],
    },
    {
      code: `${results} export const peeked = () => { const result = run(); result.isOk() && show(result.value) }`,
      errors: [{ messageId: 'okWithoutFailure' }],
    },
    // Leaving the block on ok helps only when code follows for the failure.
    {
      code: `${results} export const last = () => { const result = run(); if (result.isOk()) return result.value }`,
      errors: [{ messageId: 'okWithoutFailure' }],
    },
  ],
})
