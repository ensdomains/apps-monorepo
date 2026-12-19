import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noReadInRender } from '../../rules/noReadInRender.ts'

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

const react = `
declare function useEffect(effect: () => void | (() => void), deps?: ReadonlyArray<unknown>): void
declare function useMemo<T>(factory: () => T, deps: ReadonlyArray<unknown>): T
declare function useCallback<T>(callback: T, deps: ReadonlyArray<unknown>): T
declare function useQuery(options: unknown): { data: unknown }
declare function useMutation(options: unknown): { mutate(): void }
declare function memo<T>(component: T): T
declare function queryOptions<T>(options: T): T
declare const publicClient: { readContract(args: unknown): Promise<bigint>; getBalance(args: unknown): Promise<bigint> }
declare const transactionManager: { getTransaction(id: string): unknown }
declare function getRecords(client: unknown, args: unknown): Promise<unknown>
declare function setLabel(label: string): void
declare function fromPromise<T>(logic: (args: { input: string }) => Promise<T>): unknown
declare const NAMES: ReadonlyArray<string>
`

const fetchingHelper = `
const loadNames = async (owner: string) => {
  const response = await fetch('/names/' + owner)
  return response.json()
}
`

ruleTester.run('no-read-in-render', noReadInRender, {
  valid: [
    // The read in a query function, written in place or through a factory.
    `${react} ${fetchingHelper}
    export const Names = () => useQuery({ queryKey: ['names'], queryFn: () => loadNames('a') })`,
    `${react} ${fetchingHelper}
    const namesQueryOptions = (owner: string) => queryOptions({ queryKey: ['names', owner], queryFn: () => loadNames(owner) })
    export const useNames = (owner: string) => useQuery(namesQueryOptions(owner)).data`,
    // A write's reads in a mutation function.
    `${react} export const Price = () => useMutation({ mutationFn: () => publicClient.readContract({ functionName: 'price' }) })`,
    // A read in an event handler, written in place or through a helper.
    `${react} ${fetchingHelper}
    export const Button = () => { const onClick = async () => { setLabel(String(await loadNames('a'))) }; return onClick }`,
    `${react} export const Balance = () => useCallback(() => publicClient.getBalance({ address: '0x' }), [])`,
    // A read in an effect is the effect rules' to report.
    `${react} ${fetchingHelper}
    export const Effect = () => { useEffect(() => { void loadNames('a') }, []) }`,
    // A helper called while rendering that only builds a handler.
    `${react} ${fetchingHelper}
    const handlerFor = (owner: string) => () => loadNames(owner)
    export const Lazy = ({ owner }: { readonly owner: string }) => { const onClick = handlerFor(owner); return onClick }`,
    // Another hook is read on its own visit.
    `${react} ${fetchingHelper}
    const useLegacyNames = () => { useEffect(() => { void loadNames('a') }, []) }
    export const Legacy = () => { useLegacyNames() }`,
    // A read outside a component or hook: a helper, a loader.
    `${fetchingHelper} export const readAll = () => loadNames('all')`,
    `${fetchingHelper} export const route = { loader: () => loadNames('a') }`,
    // A function handed to a call other than memo or forwardRef is no component.
    `${react} ${fetchingHelper}
    export const OwnerActor = fromPromise(async ({ input }) => loadNames(input))`,
    `${react} ${fetchingHelper}
    export const OWNER_READS = NAMES.map((name) => loadNames(name))`,
    // The transaction manager's lookup of a transaction it holds.
    `${react} export const Pending = ({ id }: { readonly id: string }) => transactionManager.getTransaction(id)`,
  ],
  invalid: [
    {
      code: `${react} export const Price = () => { const price = publicClient.readContract({ functionName: 'price' }); return price }`,
      errors: [
        { messageId: 'reads', data: { path: 'publicClient.readContract' } },
      ],
    },
    {
      // Through a helper, in a hook.
      code: `${react} ${fetchingHelper}
      export const useNames = (owner: string) => loadNames(owner)`,
      errors: [{ messageId: 'reads', data: { path: 'loadNames > fetch' } }],
    },
    {
      // Through two helpers, in a useMemo.
      code: `${react} ${fetchingHelper}
      const refresh = () => loadNames('me')
      export function Names() { return useMemo(() => refresh(), []) }`,
      errors: [
        { messageId: 'reads', data: { path: 'refresh > loadNames > fetch' } },
      ],
    },
    {
      // An ENSjs read in a list rendered by a memoised component.
      code: `${react}
      export const Records = memo(({ names }: { readonly names: ReadonlyArray<string> }) =>
        names.map((name) => getRecords(publicClient, { name })))`,
      errors: [{ messageId: 'reads', data: { path: 'getRecords' } }],
    },
    {
      // A read in a component wrapped in both memo and forwardRef.
      code: `${react}
      declare function forwardRef<T>(component: T): T
      export const Records = memo(forwardRef(({ name }: { readonly name: string }) => getRecords(publicClient, { name })))`,
      errors: [{ messageId: 'reads', data: { path: 'getRecords' } }],
    },
    {
      // A read in a component wrapped in memo on a namespace import of another name.
      code: `${react}
      declare const R: { memo<T>(component: T): T }
      export const Records = R.memo(({ name }: { readonly name: string }) => getRecords(publicClient, { name }))`,
      errors: [{ messageId: 'reads', data: { path: 'getRecords' } }],
    },
    {
      code: `${react} export const Legacy = () => { const request = new XMLHttpRequest(); return request }`,
      errors: [{ messageId: 'reads', data: { path: 'new XMLHttpRequest' } }],
    },
    {
      // A helper's read in a loop that runs when the helper runs.
      code: `${react}
      const balancesOf = (owners: ReadonlyArray<string>) => owners.map((owner) => publicClient.getBalance({ address: owner }))
      export const Balances = ({ owners }: { readonly owners: ReadonlyArray<string> }) => balancesOf(owners)`,
      errors: [
        { messageId: 'reads', data: { path: 'balancesOf > getBalance' } },
      ],
    },
  ],
})
