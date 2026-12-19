import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noReassignedLet } from '../../rules/noReassignedLet.ts'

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

const reassigned = (name: string, count: number) => ({
  messageId: 'reassigned' as const,
  data: { name, count: String(count) },
})

ruleTester.run('no-reassigned-let', noReassignedLet, {
  valid: [
    // One write after the declaration.
    'export const one = () => { let total = 0; total = 1; return total }',
    'export const late = (flag: boolean) => { let label; label = flag ? "a" : "b"; return label }',
    // Writes in exclusive branches: one runs.
    'export const pick = (flag: boolean) => { let label: string; if (flag) { label = "a" } else { label = "b" } return label }',
    'export const chain = (n: number) => { let size: string; if (n < 1) size = "s"; else if (n < 2) size = "m"; else size = "l"; return size }',
    'export const cases = (n: number) => { let size = ""; switch (n) { case 1: size = "s"; break; case 2: size = "m"; break; default: size = "l" } return size }',
    'export const either = (flag: boolean) => { let size = 0; flag ? (size = 1) : (size = 2); return size }',
    'export const safe = (read: () => number) => { let value: number; try { value = read() } catch { value = 0 } return value }',
    // A loop accumulator: one write in the body.
    'export const sum = (values: ReadonlyArray<number>) => { let total = 0; for (const value of values) { total += value } return total }',
    'export const count = (limit: number) => { let step = 0; while (step < limit) step++; return step }',
    // A loop's own let in its head.
    'export const loop = () => { for (let index = 0; index < 3; index++) { index += 1 } }',
    'export const walk = (values: ReadonlyArray<number>) => { for (let value of values) { value = value + 1; console.log(value) } }',
    // Paths that a continue, return, throw or break separates.
    'export const scan = (bytes: ReadonlyArray<number>) => { let offset = 0; while (offset < bytes.length) { if (bytes[offset] === 0) { offset += 2; continue } offset += 1 } return offset }',
    'export const early = (flag: boolean) => { let size = 0; if (flag) { size = 1; return size } size = 2; return size }',
    'export const fail = (flag: boolean) => { let size = 0; if (flag) { size = 1; throw new Error(String(size)) } size = 2; return size }',
    'export const stop = (values: ReadonlyArray<number>) => { let last = 0; for (const value of values) { if (value < 0) { last = value; break } last = value * 2 } return last }',
    // State a closure keeps between calls: written only by nested functions.
    'export const store = () => { let current = 0; return { set: (next: number) => { current = next }, reset: () => { current = 0 }, get: () => current } }',
    'let timer: number | undefined; export const start = () => { timer = 1 }; export const stop = () => { timer = undefined }',
    // const, and a let that is never written again.
    'export const fixed = () => { const value = 1; return value }',
    'export const kept = () => { let value = 1; return value }',
    'declare let ambient: number',
  ],
  invalid: [
    {
      code: 'export const steps = () => { let total = 0; total = 1; total = 2; return total }',
      errors: [reassigned('total', 2)],
    },
    {
      code: 'export const grow = (a: boolean, b: boolean) => { let label = "x"; if (a) label += "a"; if (b) label += "b"; return label }',
      errors: [reassigned('label', 2)],
    },
    {
      code: 'export const uninitialised = () => { let value; value = 1; value++; return value }',
      errors: [reassigned('value', 2)],
    },
    {
      // A branch that writes after a step that always runs.
      code: 'export const then = (flag: boolean) => { let size = 0; size = 1; if (flag) { size = 2 } else { size = 3 } return size }',
      errors: [reassigned('size', 2)],
    },
    {
      // Two writes inside one branch still count.
      code: 'export const inside = (flag: boolean) => { let size = 0; if (flag) { size = 1; size = 2 } return size }',
      errors: [reassigned('size', 2)],
    },
    {
      code: 'export const swap = (pairs: ReadonlyArray<number>) => { let previous = 0; let current = 1; for (const pair of pairs) { previous = current; current = pair; current *= 2 } return previous + current }',
      errors: [reassigned('current', 2)],
    },
    {
      // A loop's write and one after the loop.
      code: 'export const tag = (bytes: ReadonlyArray<number>) => { let total = 0; for (const byte of bytes) { total += byte } total += total >> 16; return total }',
      errors: [reassigned('total', 2)],
    },
    {
      // A write before a conditional return, and one after it.
      code: 'export const late = (flag: boolean) => { let size = 0; if (flag) { size = 1; if (size > 0) return size } size = 2; return size }',
      errors: [reassigned('size', 2)],
    },
    {
      // A case of a switch that writes twice.
      code: 'export const cases = (n: number) => { let size = ""; switch (n) { case 1: size = "s"; size += "!"; break; default: size = "l" } return size }',
      errors: [reassigned('size', 2)],
    },
    {
      // A try block that writes, then a finally that writes again.
      code: 'export const tidy = (read: () => number) => { let value = 0; try { value = read() } finally { value += 1 } return value }',
      errors: [reassigned('value', 2)],
    },
    {
      code: 'let state = 0; state = 1; state = 2; export { state }',
      errors: [reassigned('state', 2)],
    },
    {
      code: 'export const destructured = (source: { a: number }) => { let a = 0; ({ a } = source); a = a + 1; return a }',
      errors: [reassigned('a', 2)],
    },
  ],
})
