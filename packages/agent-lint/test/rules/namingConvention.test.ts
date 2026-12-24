import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import type { TSESLint } from '@typescript-eslint/utils'
import { afterAll, describe, expect, it } from 'vitest'
import { eslintConfig } from '../../src/eslintConfig.ts'
import { withGuidance } from '../../src/guidance.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const RULE = '@typescript-eslint/naming-convention'

/** The options agent-lint gives the rule in source code, read from its own config. */
const options = (() => {
  const setting = eslintConfig('/repo')
    .map((block) => block.rules?.[RULE])
    .find((value) => value !== undefined)
  if (!Array.isArray(setting)) throw new Error(`${RULE} has no options`)
  const [, ...rest] = setting
  return rest
})()

type InstalledRule = TSESLint.RuleModule<string, ReadonlyArray<unknown>>

/** typescript-eslint types its plugin without its rules; this finds the one under test. */
const isRule = (value: unknown): value is InstalledRule =>
  typeof value === 'object' &&
  value !== null &&
  'create' in value &&
  typeof value.create === 'function'

/** The rule as agent-lint installs it, from its own config's plugin. */
const rule: unknown = eslintConfig('/repo')
  .map((block) => block.plugins?.['@typescript-eslint']?.rules)
  .find((rules) => rules !== undefined)?.['naming-convention']
if (!isRule(rule)) throw new Error(`${RULE} is not installed`)

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      projectService: true,
      tsconfigRootDir: join(import.meta.dirname, '..', 'rule-fixtures'),
    },
  },
})

const named = (code: string) => ({ code, options })
const reported = (code: string, messageId: string) => ({
  code,
  options,
  errors: [{ messageId }],
})

ruleTester.run('naming-convention, as agent-lint sets it', rule, {
  valid: [
    // Forms: camelCase values and functions, PascalCase components and types, UPPER_SNAKE constants.
    named('export const renewalPrice = 1'),
    named('export const NameCard = () => null'),
    named('export const MAX_LABEL_LENGTH = 255'),
    named('export function calculateRenewalPrice() { return 1 }'),
    named('export type RenewalQuote = { readonly price: number }'),
    named('export const render = (Icon: () => null) => Icon'),
    // A name taken from an object, and Node's own names.
    named(
      'declare const row: { readonly block_number: number }; export const { block_number } = row',
    ),
    named('const __dirname = "."; export { __dirname }'),
    named('export const read = (_unused: number) => 1'),
    // Booleans with a prefix, and a digit before the capital.
    named('export const isNameAvailable = true'),
    named('export const is2LD = true'),
    named('export const canEdit = (canSave: boolean) => canSave'),
    named('export const IS_PRODUCTION = false'),
    // A boolean destructured from an object is the object's.
    named(
      'declare const props: { readonly disabled: boolean }; export const { disabled } = props',
    ),
    // A class field named as a DOM attribute mirrors it.
    named('export class Toggle { disabled = false; isOpen = false }'),
    // An auto-accessor that holds no boolean, and one whose name has the prefix.
    named('export class Counter { accessor count = 2 }'),
    named("export class Label { accessor label: string = '' }"),
    named('export class Session { accessor isReady = true }'),
  ],
  invalid: [
    reported('export const today_notifications = [1]', 'doesNotMatchFormat'),
    reported('export function load_names() { return 1 }', 'doesNotMatchFormat'),
    reported('export type TOKEN_SYMBOL = "ETH"', 'doesNotMatchFormat'),
    reported(
      'export const read = (raw_value: string) => raw_value',
      'doesNotMatchFormat',
    ),
    // A boolean without a prefix, and a prefix with no capital.
    reported('export const available = true', 'satisfyCustom'),
    reported('export const is2fa = true', 'satisfyCustom'),
    // The page's prefixes only: a negative `cannot` is `can` turned around.
    reported(
      'export const canEdit = (cannotSave: boolean) => !cannotSave',
      'satisfyCustom',
    ),
    reported('export const toggle = (open: boolean) => !open', 'satisfyCustom'),
    // A boolean class field.
    reported('export class Session { expired = false }', 'satisfyCustom'),
    reported(
      'export class Session { constructor(readonly expired: boolean) {} }',
      'satisfyCustom',
    ),
    // A boolean auto-accessor and a boolean getter.
    reported('export class Session { accessor ready = true }', 'satisfyCustom'),
    reported(
      'export class Session { accessor ready: boolean | undefined }',
      'satisfyCustom',
    ),
    reported(
      'export class Session { get ready(): boolean { return true } }',
      'satisfyCustom',
    ),
  ],
})

describe('the guidance on a naming-convention finding', () => {
  it('keeps the message of a name in the wrong form, which says what to write', () => {
    const message =
      'Variable name `recent_items` must match one of the following formats: camelCase, PascalCase, UPPER_CASE'
    expect(withGuidance({ rule: RULE, message }).message).toBe(message)
  })

  it('asks for a capital after the digits of a name that has its prefix', () => {
    const message =
      'Variable name `is2fa` must match the RegExp: /^(?:(?:is|has|should|can)[0-9]*[A-Z]|(?:IS|HAS|SHOULD|CAN)_[A-Z0-9_]+$)/u'
    expect(withGuidance({ rule: RULE, message }).message).toBe(
      'A boolean starts with is, has, should or can, and a capital follows any digits: write `is2Fa` for `is2fa`.',
    )
  })

  it('asks for can, negated where it is read, for a name that starts with cannot', () => {
    const message =
      'Parameter name `cannotSave` must match the RegExp: /^(?:(?:is|has|should|can)[0-9]*[A-Z]|(?:IS|HAS|SHOULD|CAN)_[A-Z0-9_]+$)/u'
    expect(withGuidance({ rule: RULE, message }).message).toBe(
      'A boolean starts with is, has, should or can: write `canSave` for `cannotSave`, and negate it where it is read.',
    )
  })
})
