import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { resultQueryFnWrapper } from '../../rules/resultQueryFnWrapper.ts'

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

const queries = `
import { ok, okAsync, type Result, type ResultAsync } from 'neverthrow'
declare function useQuery<T>(options: { queryKey: ReadonlyArray<unknown>; queryFn: () => T | Promise<T> }): T
declare function queryOptions<T>(options: { queryKey: ReadonlyArray<unknown>; queryFn: () => T | Promise<T> }): T
declare function resultQueryOptions<T, E>(options: { queryKey: ReadonlyArray<unknown>; queryFn: () => Result<T, E> | ResultAsync<T, E> }): T
declare function resultInfiniteQueryOptions<T, E>(options: { queryKey: ReadonlyArray<unknown>; queryFn: () => ResultAsync<T, E> }): T
declare const skipToken: unique symbol
const fetchName = (): ResultAsync<string, Error> => okAsync('name')
const readName = (): Result<string, Error> => ok('name')
`

ruleTester.run('result-query-fn-wrapper', resultQueryFnWrapper, {
  valid: [
    `${queries} export const a = resultQueryOptions({ queryKey: ['name'], queryFn: fetchName })`,
    `${queries} export const b = resultQueryOptions({ queryKey: ['name'], queryFn: () => readName() })`,
    `${queries} export const c = resultInfiniteQueryOptions({ queryKey: ['name'], queryFn: fetchName })`,
    `${queries} export const d = resultQueryOptions({ queryKey: ['name'], queryFn: () => fetchName() } as const)`,
    // The query function unwraps the Result itself into plain data.
    `${queries} export const e = useQuery({ queryKey: ['name'], queryFn: () => fetchName().match((name) => name, () => '') })`,
    `${queries} export const f = useQuery({ queryKey: ['name'], queryFn: async () => 'name' })`,
    // Options held in a const that only the wrapper receives, or spread into its argument.
    `${queries} const options = { queryKey: ['name'], queryFn: fetchName }; export const i = resultQueryOptions(options)`,
    `${queries} const base = { queryKey: ['name'], queryFn: fetchName } satisfies object; export const j = resultQueryOptions({ ...base })`,
    // Options returned by a factory of the file whose every call goes to the wrapper.
    `${queries} const nameParts = (name: string) => ({ queryKey: ['name', name], queryFn: fetchName }); export const k = (name: string) => resultQueryOptions(nameParts(name))`,
    `${queries} function nameParts(name: string) { return { queryKey: ['name', name], queryFn: () => readName() } } export const l = resultQueryOptions(nameParts('a')); export const m = resultQueryOptions({ ...nameParts('b') })`,
    // A type query of the factory hands no options on.
    `${queries} const nameParts = (name: string) => ({ queryKey: ['name', name], queryFn: fetchName }); export type NameParts = ReturnType<typeof nameParts>; export const n = (name: string) => resultQueryOptions(nameParts(name))`,
    // The factory's call held in a const that only the wrapper reads.
    `${queries} const nameParts = (name: string) => ({ queryKey: ['name', name], queryFn: fetchName }); export const o = (name: string) => { const parts = nameParts(name); return resultQueryOptions(parts) }`,
    // Another key, or a queryFn that is not in an object literal.
    `${queries} export const g = { fetch: fetchName }`,
    `${queries} declare const options: { queryFn: () => ResultAsync<string, Error> }; export const h = options.queryFn`,
  ],
  invalid: [
    {
      code: `${queries} export const a = useQuery({ queryKey: ['name'], queryFn: fetchName })`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      code: `${queries} export const b = queryOptions({ queryKey: ['name'], queryFn: () => readName() })`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      // A promise of a Result.
      code: `${queries} export const c = useQuery({ queryKey: ['name'], queryFn: async () => readName() })`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      // The method form and a string key.
      code: `${queries} export const d = useQuery({ queryKey: ['name'], queryFn() { return fetchName() } })`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      code: `${queries} export const e = useQuery({ queryKey: ['name'], 'queryFn': fetchName })`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      // Shorthand, and a query function that may be skipped.
      code: `${queries} declare const enabled: boolean; const queryFn = enabled ? fetchName : skipToken; export const f = { queryKey: ['name'], queryFn }`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      // Options held apart that also go somewhere other than the wrapper.
      code: `${queries} const options = { queryKey: ['name'], queryFn: fetchName }; export const g = resultQueryOptions(options); export const h = useQuery(options)`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      code: `${queries} export const options = { queryKey: ['name'], queryFn: fetchName }`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      // An exported factory: its callers are not known.
      code: `${queries} export const nameParts = (name: string) => ({ queryKey: ['name', name], queryFn: fetchName })`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      code: `${queries} export function nameParts(name: string) { return { queryKey: ['name', name], queryFn: fetchName } } export const k = resultQueryOptions(nameParts('a'))`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      // A factory one of whose calls goes elsewhere, or that is passed on uncalled.
      code: `${queries} const nameParts = (name: string) => ({ queryKey: ['name', name], queryFn: fetchName }); export const k = resultQueryOptions(nameParts('a')); export const l = useQuery(nameParts('b'))`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      code: `${queries} const nameParts = (name: string) => ({ queryKey: ['name', name], queryFn: fetchName }); export const k = resultQueryOptions(nameParts('a')); export const factories = [nameParts]`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      // A type query beside a call that goes elsewhere.
      code: `${queries} const nameParts = (name: string) => ({ queryKey: ['name', name], queryFn: fetchName }); export type NameParts = ReturnType<typeof nameParts>; export const k = useQuery(nameParts('a'))`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      // A factory known only to a type: nothing hands its options to the wrapper.
      code: `${queries} const nameParts = (name: string) => ({ queryKey: ['name', name], queryFn: fetchName }); export type NameParts = ReturnType<typeof nameParts>`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      // The factory's call held in a const that something else reads as well.
      code: `${queries} const nameParts = (name: string) => ({ queryKey: ['name', name], queryFn: fetchName }); export const k = (name: string) => { const parts = nameParts(name); useQuery(parts); return resultQueryOptions(parts) }`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      // Returned by a function nested in the factory, not by the factory.
      code: `${queries} const nameParts = (name: string) => { const inner = () => { return { queryKey: ['name', name], queryFn: fetchName } }; return inner() }; export const k = resultQueryOptions(nameParts('a'))`,
      errors: [{ messageId: 'unwrapped' }],
    },
    {
      // The wrapper's second argument is not its options.
      code: `${queries} declare function resultQueryOptionsLike(first: unknown, second: unknown): void; resultQueryOptionsLike({}, { queryFn: fetchName })`,
      errors: [{ messageId: 'unwrapped' }],
    },
  ],
})
