import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noWrapperQueryHook } from '../../rules/noWrapperQueryHook.ts'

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

const imports = `
import { useQuery, useQueries, useSuspenseQuery } from '@tanstack/react-query'
declare const getProfileQueryOptions: (name: string) => { queryKey: unknown[] }
declare const useConnection: () => { address: string }
`

ruleTester.run('no-wrapper-query-hook', noWrapperQueryHook, {
  valid: [
    // The factory called with the hook where the data is used.
    `${imports} export const Profile = ({ name }: { name: string }) => { const { data } = useQuery(getProfileQueryOptions(name)); return data }`,
    // A reason in place, inside the hook or on its declaration.
    `${imports} export const useProfile = (name: string) => {
      // Every profile read waits for the wallet, which the factory cannot see.
      return useQuery(getProfileQueryOptions(name))
    }`,
    `${imports}
    /** Wraps useQuery: the connected address comes from wagmi's context. */
    export const useOwnProfile = () => useQuery(getProfileQueryOptions(useConnection().address))`,
    `${imports}
    // The account switcher needs one place that reads the address.
    export function useOwnProfile() { return useQuery(getProfileQueryOptions('a')) }`,
    // A hook that does more with the result than return it.
    `${imports} export const useProfileName = (name: string) => { const query = useQuery(getProfileQueryOptions(name)); return query.data }`,
    `${imports} export const useProfile = (name: string) => { const query = useQuery(getProfileQueryOptions(name)); return { ...query, name } }`,
    // A function that is not a hook.
    `${imports} export const readProfile = (name: string) => useQuery(getProfileQueryOptions(name))`,
    // A useQuery that is not TanStack Query's.
    `declare const useQuery: (key: string) => string
    export const useLabel = () => useQuery('label')`,
    `import { useQuery } from './localQuery'
    export const useLabel = () => useQuery('label')`,
    // The returned value comes from an inner callback, not from the hook's own body.
    `${imports} export const useNames = (names: string[]) => names.map((name) => getProfileQueryOptions(name))`,
    // A let that is written again is not the hook's result as it is.
    `${imports} export const useProfile = (name: string, fallback: ReturnType<typeof useQuery>) => { let query = useQuery(getProfileQueryOptions(name)); query = fallback; return query }`,
  ],
  invalid: [
    {
      code: `${imports} export const useProfile = (name: string) => useQuery(getProfileQueryOptions(name))`,
      errors: [{ messageId: 'wrapper', data: { queryHook: 'useQuery' } }],
    },
    {
      code: `${imports} export const useProfile = (name: string) => { return useSuspenseQuery(getProfileQueryOptions(name)) }`,
      errors: [
        { messageId: 'wrapper', data: { queryHook: 'useSuspenseQuery' } },
      ],
    },
    {
      code: `${imports} export function useProfiles(names: string[]) { return useQueries({ queries: names.map(getProfileQueryOptions) }) }`,
      errors: [{ messageId: 'wrapper', data: { queryHook: 'useQueries' } }],
    },
    {
      code: `${imports} export const useOwnProfile = () => { const { address } = useConnection(); const query = useQuery(getProfileQueryOptions(address)); return query }`,
      errors: [{ messageId: 'wrapper', data: { queryHook: 'useQuery' } }],
    },
    {
      code: `import { useQuery as useTanstackQuery } from '@tanstack/react-query'
      declare const options: { queryKey: unknown[] }
      export default function useThing() { return useTanstackQuery(options) }`,
      errors: [
        { messageId: 'wrapper', data: { queryHook: 'useTanstackQuery' } },
      ],
    },
    {
      // A comment inside a nested function belongs to that function, not to the hook.
      code: `${imports} export const useThing = (id: string) => useQuery({ queryKey: ['thing', { id }], queryFn: () => { /* trim the id */ return id.trim() } })`,
      errors: [{ messageId: 'wrapper' }],
    },
    {
      // Nor does one on an option of the query.
      code: `${imports} export const useThing = (id: string) => useQuery({
        // Refetch when the tab regains focus.
        queryKey: ['thing', { id }],
      })`,
      errors: [{ messageId: 'wrapper' }],
    },
    {
      // A comment elsewhere in the file is no reason for this hook.
      code: `${imports}
      // Profiles are read with the factory below.
      export const PROFILE_SCOPE = 'profile'
      export const useProfile = (name: string) => useQuery(getProfileQueryOptions(name))`,
      errors: [{ messageId: 'wrapper' }],
    },
  ],
})
