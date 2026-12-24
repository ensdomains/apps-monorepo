import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { clientQueryOptions } from '../../rules/clientQueryOptions.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      projectService: true,
      tsconfigRootDir: join(import.meta.dirname, '..', 'rule-fixtures'),
    },
  },
})

/**
 * TanStack's client as the package declares it. The fixtures cannot import
 * the package, so each case is a script that declares the module itself.
 */
const queryCore = `
declare module '@tanstack/query-core' {
  export class QueryClient {
    query(options: object): Promise<unknown>
    infiniteQuery(options: object): Promise<unknown>
    fetchQuery(options: object): Promise<unknown>
    prefetchQuery(options: object): Promise<void>
    ensureQueryData(options: object): Promise<unknown>
    fetchInfiniteQuery(options: object): Promise<unknown>
    prefetchInfiniteQuery(options: object): Promise<void>
    ensureInfiniteQueryData(options: object): Promise<unknown>
    invalidateQueries(filters: object): Promise<void>
  }
}
type QueryClient = import('@tanstack/query-core').QueryClient
declare const nameQueryOptions: (name: string) => { queryKey: ReadonlyArray<unknown>; queryFn: () => Promise<string> }
declare const getName: (name: string) => Promise<string>
`

const inlineOptions = [{ messageId: 'inlineOptions' as const }]

ruleTester.run('client-query-options', clientQueryOptions, {
  valid: [
    // The resource's options factory, alone or spread with per-call settings.
    `${queryCore} const load = (queryClient: QueryClient) => queryClient.fetchQuery(nameQueryOptions('a'))`,
    `${queryCore} const load = (queryClient: QueryClient) => queryClient.fetchQuery({ ...nameQueryOptions('a'), staleTime: 0 })`,
    // A filter is not a query's options: its keys are other rules' concern.
    `${queryCore} const clear = (queryClient: QueryClient) => queryClient.invalidateQueries({ queryKey: ['names'] })`,
    // Not TanStack's client: a store with a method of the same name.
    `declare const store: { fetchQuery(options: object): Promise<unknown> }; const load = () => store.fetchQuery({ queryKey: ['a'], queryFn: () => 1 })`,
    `declare const database: { query(options: object): Promise<unknown> }; const load = () => database.query({ queryKey: ['a'], queryFn: () => 1 })`,
    // The methods that replace the deprecated ones, given the factory.
    `${queryCore} const load = (queryClient: QueryClient) => queryClient.query(nameQueryOptions('a'))`,
    `${queryCore} const load = (queryClient: QueryClient) => queryClient.infiniteQuery({ ...nameQueryOptions('a'), staleTime: 0 })`,
    // An options object built elsewhere and passed by name.
    `${queryCore} const options = { queryKey: ['name'], queryFn: () => getName('a') }; const load = (queryClient: QueryClient) => queryClient.fetchQuery(options)`,
  ],
  invalid: [
    {
      code: `${queryCore} const loadName = (queryClient: QueryClient, name: string) => queryClient.fetchQuery({ queryKey: ['name', { name }], queryFn: () => getName(name) })`,
      errors: inlineOptions,
    },
    {
      code: `${queryCore} const loader = ({ context }: { context: { queryClient: QueryClient } }) => context.queryClient.ensureQueryData({ queryKey: ['name'], queryFn: () => getName('a') })`,
      errors: inlineOptions,
    },
    {
      code: `${queryCore} const warm = (queryClient: QueryClient | undefined) => queryClient?.prefetchQuery({ queryFn: () => getName('a') })`,
      errors: inlineOptions,
    },
    {
      code: `${queryCore} const warm = (queryClient: QueryClient) => queryClient.prefetchInfiniteQuery({ ...nameQueryOptions('a'), queryKey: ['other'] })`,
      errors: inlineOptions,
    },
    {
      code: `${queryCore} declare const ref: { readonly current: QueryClient }; const read = () => ref.current.fetchInfiniteQuery({ queryKey: ['a'], queryFn: () => 1 })`,
      errors: inlineOptions,
    },
    {
      code: `${queryCore} class AppClient extends (class {} as typeof import('@tanstack/query-core').QueryClient) {} const read = (client: AppClient) => client.ensureInfiniteQueryData({ queryKey: ['a'], queryFn: () => 1 })`,
      errors: inlineOptions,
    },
    {
      code: `${queryCore} const read = (queryClient: QueryClient) => { const client = queryClient; return client.fetchQuery({ queryKey: ['a'], queryFn: () => 1 }) }`,
      errors: inlineOptions,
    },
    {
      code: `${queryCore} const loadName = (queryClient: QueryClient, name: string) => queryClient.query({ queryKey: ['name', { name }], queryFn: () => getName(name) })`,
      errors: inlineOptions,
    },
    {
      code: `${queryCore} const loader = ({ context }: { context: { queryClient: QueryClient } }) => context.queryClient.infiniteQuery({ ...nameQueryOptions('a'), queryKey: ['other'] })`,
      errors: inlineOptions,
    },
  ],
})
