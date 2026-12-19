import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noNumberOnBigint } from '../../rules/noNumberOnBigint.ts'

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

ruleTester.run('no-number-on-bigint: bigint literals', noNumberOnBigint, {
  valid: [
    'export const fee = 5n',
    'export const wei = 10n ** 18n',
    'export const negative = -1n',
    // A value read at run time, not a literal written in the code.
    'declare const typed: string; export const amount = BigInt(typed)',
    'declare const count: number; export const amount = BigInt(count)',
    // A local function named BigInt is not the global.
    'const BigInt = (value: number): number => value; export const same = BigInt(5)',
  ],
  invalid: [
    {
      code: 'export const fee = BigInt(5)',
      errors: [{ messageId: 'literal' }],
    },
    {
      code: 'export const none = BigInt(0)',
      errors: [{ messageId: 'literal' }],
    },
    {
      code: 'export const negative = BigInt(-1)',
      errors: [{ messageId: 'literal' }],
    },
    {
      code: 'export const wei = BigInt(1e18)',
      errors: [{ messageId: 'literal' }],
    },
    {
      code: 'export const mask = BigInt(0xff)',
      errors: [{ messageId: 'literal' }],
    },
    {
      code: 'export const withFee = (amount: bigint) => amount * BigInt(100)',
      errors: [{ messageId: 'literal' }],
    },
  ],
})

ruleTester.run('no-number-on-bigint: the names it spares', noNumberOnBigint, {
  valid: [
    // Times, durations, block numbers, nonces and chain ids, which reach
    // the page as dates, labels and table cells.
    'declare const expiry: bigint; export const shownExpiry = Number(expiry)',
    'declare const duration: bigint; export const label = Number(duration)',
    'declare const entry: { readonly blockNumber: bigint }; export const row = { blockNumber: Number(entry.blockNumber) }',
    'declare const nonce: bigint; export const shownNonce = Number(nonce)',
    'declare const raw: bigint; export const chainId = Number(raw)',
    // A gas overhead and a signature's v, which viem's ABI types want as a
    // number.
    'declare const caps: { readonly maxRefundGasOverhead: bigint }; export const session = { maxRefundGasOverhead: Number(caps.maxRefundGasOverhead) }',
    'declare const parity: bigint; export const signature = { v: Number(parity) }',
  ],
  invalid: [
    {
      // A role bitmap.
      code: 'declare const fuses: bigint; export const shown = Number(fuses)',
      errors: [{ messageId: 'converted' }],
    },
    {
      code: 'declare const raw: bigint; export const fuses = Number(raw)',
      errors: [{ messageId: 'converted' }],
    },
    {
      // A status code.
      code: 'declare const result: { readonly status: bigint }; export const code = Number(result.status)',
      errors: [{ messageId: 'converted' }],
    },
  ],
})
