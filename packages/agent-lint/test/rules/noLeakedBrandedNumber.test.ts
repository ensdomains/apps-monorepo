import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noLeakedBrandedNumber } from '../../rules/noLeakedBrandedNumber.ts'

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

const brands = `
declare const resourceIdBrand: unique symbol
type ResourceId = bigint & { readonly [resourceIdBrand]: 'ResourceId' }
type Seconds = number & { readonly __brand: 'Seconds' }
type Label = string & { readonly __brand: 'Label' }
declare const resourceId: ResourceId | undefined
declare const duration: Seconds
declare const label: Label
declare const plain: bigint
declare const expiryDate: Date | undefined
`

const at = (code: string) => ({
  code: `${brands}${code}`,
  filename: 'react.tsx',
})

ruleTester.run('no-leaked-branded-number', noLeakedBrandedNumber, {
  valid: [
    // A boolean on the left, or an explicit nullish test.
    at('export const a = <div>{resourceId != null && <span>set</span>}</div>'),
    at('export const b = <div>{!resourceId && <span>unset</span>}</div>'),
    at('export const c = <div>{duration > 0 && <span>{duration}</span>}</div>'),
    // A branded string and a plain bigint are other rules' concern.
    at('export const d = <div>{label && <span>{label}</span>}</div>'),
    at('export const e = <div>{plain && <span>amount</span>}</div>'),
    // A union with a plain number beside an intersection is the installed rule's.
    at(
      'declare const either: number | (number & { readonly __brand: "Seconds" }) | undefined; export const h = <div>{either && <span>set</span>}</div>',
    ),
    // A ternary whose branches hold no &&.
    at('export const f = <div>{resourceId ? <span>set</span> : null}</div>'),
    // Outside JSX.
    at('export const g = resourceId && expiryDate'),
  ],
  invalid: [
    {
      // A branded bigint that may be zero.
      ...at('export const a = <div>{resourceId && <span>set</span>}</div>'),
      errors: [
        { messageId: 'leaked', data: { text: 'resourceId', kind: 'bigint' } },
      ],
    },
    {
      // The first operand of a chain, as at the subnames page.
      ...at(
        'declare const change: { readonly resourceId?: ResourceId } | null; export const b = <div>{change?.resourceId && expiryDate && <span>change</span>}</div>',
      ),
      errors: [
        {
          messageId: 'leaked',
          data: { text: 'change?.resourceId', kind: 'bigint' },
        },
      ],
    },
    {
      // A branded number.
      ...at(
        'export const c = <div>{duration && <span>{duration}</span>}</div>',
      ),
      errors: [
        { messageId: 'leaked', data: { text: 'duration', kind: 'number' } },
      ],
    },
    {
      // Inside a ternary's branch, and through a local variable.
      ...at(
        'const badge = resourceId && <span>set</span>; export const d = <div>{expiryDate ? badge : null}</div>',
      ),
      errors: [{ messageId: 'leaked' }],
    },
    {
      // In an attribute.
      ...at(
        'declare const Row: (props: { readonly extra: unknown }) => null; export const e = <Row extra={resourceId && <span>set</span>} />',
      ),
      errors: [{ messageId: 'leaked' }],
    },
  ],
})
