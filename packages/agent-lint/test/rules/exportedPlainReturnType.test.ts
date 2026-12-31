import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { exportedPlainReturnType } from '../../rules/exportedPlainReturnType.ts'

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

const missing = [{ messageId: 'missing' as const }]

// Stand-ins for a library's generic calls, whose return type the library derives.
const library = `
type Context<T> = { readonly value: T }
declare function use<T>(context: Context<T>): T
declare function select<T, R>(value: T, pick: (value: T) => R): R
declare const themeColor: Context<string | undefined>
declare function isWide(query: string): boolean
declare const store: { set(value: boolean): void }
`

ruleTester.run('exported-plain-return-type', exportedPlainReturnType, {
  valid: [
    // A return type written, a type guard included.
    'export const isOpen = (count: number): boolean => count > 1',
    'export const isText = (value: unknown): value is string => typeof value === "string"',
    'export function label(count: number): string { return String(count) }',
    // A type on the const.
    'export const isOpen: (count: number) => boolean = (count) => count > 1',
    // Not a function expression.
    'declare function make(): () => boolean\nexport const isOpen = make()',
    'export const limit = 3',
    // Anything but a plain value.
    'export const pair = (count: number) => ({ count })',
    'export const later = async (count: number) => count > 1',
    'export const list = (count: number) => [count]',
    'export const handler = (count: number) => () => count',
    'export const same = <T,>(value: T) => value',
    'export const either = (count: number) => (count > 1 ? { count } : undefined)',
    // A union of literals alone may have its right name elsewhere.
    "export const route = (isOld: boolean) => (isOld ? ('/old/$name' as const) : ('/new/$name' as const))",
    "export const locale = (isSwedish: boolean) => (isSwedish ? ('sv' as const) : ('en' as const))",
    // A string mapping (as a template literal type) and an enum member are named types.
    'declare function shout(value: string): Uppercase<string>\nexport const loud = (value: string) => shout(value)',
    'enum Size { Small, Large }\nexport const size = (isBig: boolean) => (isBig ? Size.Large : Size.Small)',
    // Components.
    'export const Empty = () => null',
    'export function Title() { return "title" }',
    // Overloads state the types in their signatures.
    'export function pad(value: string): string\nexport function pad(value: number): string\nexport function pad(value: string | number) { return String(value) }',
    // Not exported.
    'const isOpen = (count: number) => count > 1\nexport const shown = isOpen(2)',
    // What a generic call gives, whose type the library derives.
    `${library}export const useThemeColor = () => use(themeColor)`,
    `${library}export const usePage = () => select({ page: 1 }, (search) => search.page)`,
    `${library}export const useColorName = () => { const color = use(themeColor); return color ?? "none" }`,
    `${library}export const useLength = () => use({ value: "text" }).length`,
    // Also a method of a generic type that gives its element: left to the reader.
    'export const total = (values: ReadonlyArray<bigint>) => values.reduce((sum, value) => sum + value, 0n)',
  ],
  invalid: [
    {
      code: 'export const isOpen = (count: number) => count > 1',
      errors: missing,
    },
    {
      code: 'export function label(count: number) { return String(count) }',
      errors: missing,
    },
    {
      code: 'export default function (count: number) { return count > 1 }',
      errors: missing,
    },
    {
      code: 'export const total = (values: ReadonlyArray<bigint>) => { let sum = 0n; for (const value of values) sum += value; return sum }',
      errors: missing,
    },
    {
      code: 'export const nothing = (values: Array<number>) => { values.length = 0 }',
      errors: missing,
    },
    {
      code: 'export const maybe = (text: string) => (text === "" ? undefined : text)',
      errors: missing,
    },
    {
      code: 'export const level = (count: number, text: string) => (count > 1 ? text : 3)',
      errors: missing,
    },
    // A type predicate the compiler infers.
    {
      code: 'export const isMissing = (value: string | undefined) => value === undefined',
      errors: missing,
    },
    // A plain value from a call whose declared type is plain, not derived.
    {
      code: `${library}export const useIsWide = () => isWide("(min-width: 40rem)")`,
      errors: missing,
    },
    {
      code: `${library}export const open = () => store.set(true)`,
      errors: missing,
    },
    {
      code: 'export const isOpen = function (count: number) { return count > 1 }',
      errors: missing,
    },
  ],
})
