import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noEffectHelperIo } from '../../rules/noEffectHelperIo.ts'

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
declare function useLayoutEffect(effect: () => void | (() => void), deps?: ReadonlyArray<unknown>): void
declare function useCallback<T>(callback: T, deps: ReadonlyArray<unknown>): T
declare const React: { useEffect: typeof useEffect }
declare function setNames(names: unknown): void
declare const publicClient: { readContract(args: unknown): Promise<bigint>; getBlockNumber(): Promise<bigint>; getTransaction(args: unknown): Promise<unknown> }
declare const transactionManager: { startTransaction(intent: unknown): string; getTransaction(id: string): { subscribe(listener: () => void): () => void } | undefined }
declare function queryOptionsFor(options: { queryFn: () => Promise<unknown> }): unknown
declare function prefetch(options: unknown): Promise<void>
declare function readStoredDraft(): string | null
declare const queryClient: { invalidateQueries(filters: unknown): Promise<void> }
declare const namesQuery: { refetch(): Promise<unknown> }
`

const fetchingHelper = `
const loadNames = async (owner: string) => {
  const response = await fetch('/names/' + owner)
  return response.json()
}
`

ruleTester.run('no-effect-helper-io', noEffectHelperIo, {
  valid: [
    // A helper that does no I/O.
    `${react} const format = (value: string) => value.trim()
    export const Title = () => { useEffect(() => { document.title = format('x') }, []) }`,
    // The fetch outside an effect: a query function.
    `${react} ${fetchingHelper}
    export const options = queryOptionsFor({ queryFn: () => loadNames('a') })`,
    // A helper handed to TanStack Query inside an effect runs in the query, not the effect.
    `${react} ${fetchingHelper}
    export const Warm = () => { useEffect(() => { void prefetch(queryOptionsFor({ queryFn: () => loadNames('a') })) }, []) }`,
    // A direct fetch is the plugin no-effect-data-fetching's to report.
    `${react} export const Direct = () => { useEffect(() => { void fetch('/names') }, []) }`,
    // A function the effect defines is read in place; its direct fetch is the plugin's.
    `${react} export const Local = () => { useEffect(() => { const load = async () => { await fetch('/x') }; void load() }, []) }`,
    // A declared function has no body to follow.
    `${react} declare function remote(): Promise<void>
    export const Declared = () => { useEffect(() => { void remote() }, []) }`,
    // A helper that reads local storage, not the network.
    `${react} const restore = () => readStoredDraft()
    export const Draft = () => { useEffect(() => { setNames(restore()) }, []) }`,
    // Four helpers deep is past the depth followed.
    `${react} ${fetchingHelper}
    const one = () => loadNames('a')
    const two = () => one()
    const three = () => two()
    export const Deep = () => { useEffect(() => { void three() }, []) }`,
    // The transaction manager's lookup of a transaction it holds is no chain read.
    `${react} const waitForApproval = (id: string, onDone: () => void) => transactionManager.getTransaction(id)?.subscribe(onDone)
    export const Approval = ({ id }: { readonly id: string }) => { useEffect(() => waitForApproval(id, () => setNames([])), [id]) }`,
    // Listeners that ask a query to fetch again, set state, log or change the page.
    `${react} const refreshNames = () => queryClient.invalidateQueries({ queryKey: ['names'] })
    export const Focus = () => {
      useEffect(() => {
        const onFocus = () => { void refreshNames() }
        window.addEventListener('focus', onFocus)
        return () => window.removeEventListener('focus', onFocus)
      }, [])
    }`,
    `${react} const refetchNames = () => namesQuery.refetch()
    export const Online = () => { useEffect(() => { window.addEventListener('online', () => { void refetchNames() }) }, []) }`,
    `${react} const keyOf = (event: KeyboardEvent) => event.key
    export const Shortcut = () => { useEffect(() => { window.addEventListener('keydown', (event) => { setNames(keyOf(event)) }) }, []) }`,
    `${react} const showWidth = () => { console.info('resized'); document.title = String(window.innerWidth) }
    export const Resize = () => { useEffect(() => { window.addEventListener('resize', showWidth) }, []) }`,
    // A write reached only through a listener the effect registers.
    `${react} const submit = () => transactionManager.startTransaction({ kind: 'set' })
    export const Shortcut = () => { useEffect(() => { window.addEventListener('keydown', () => { submit() }) }, []) }`,
    `${react} const verify = (address: string) => fetch('/verify/' + address, { method: 'POST' })
    const watchOnline = () => window.addEventListener('online', () => { void verify('a') })
    export const Verify = () => { useEffect(() => { watchOnline() }, []) }`,
    // A timer handed a helper that does no I/O.
    `${react} const tidy = () => { document.title = 'done' }
    export const Tidy = () => { useEffect(() => { const timer = setTimeout(tidy, 10); return () => clearTimeout(timer) }, []) }`,
    // A helper that starts a transaction, called from a click handler.
    `${react} const submit = () => transactionManager.startTransaction({ kind: 'set' })
    export const Button = () => { const onClick = () => { submit() }; return onClick }`,
  ],
  invalid: [
    {
      code: `${react} ${fetchingHelper}
      export const Names = () => { useEffect(() => { void loadNames('a').then(setNames) }, []) }`,
      errors: [{ messageId: 'fetches', data: { path: 'loadNames > fetch' } }],
    },
    {
      code: `${react} ${fetchingHelper}
      export const Names = () => { React.useEffect(() => { void loadNames('a') }, []) }`,
      errors: [{ messageId: 'fetches' }],
    },
    {
      code: `${react} ${fetchingHelper}
      export const Names = () => { useLayoutEffect(() => { void loadNames('a') }, []) }`,
      errors: [{ messageId: 'fetches' }],
    },
    {
      // Through a second helper, and from a function the effect defines.
      code: `${react} ${fetchingHelper}
      const refresh = () => loadNames('me')
      export const Names = () => { useEffect(() => { const run = async () => { setNames(await refresh()) }; void run() }, []) }`,
      errors: [
        { messageId: 'fetches', data: { path: 'refresh > loadNames > fetch' } },
      ],
    },
    {
      // A chain read, through a useCallback in the component.
      code: `${react}
      export const Price = () => {
        const read = useCallback(() => publicClient.readContract({ functionName: 'price' }), [])
        useEffect(() => { void read() }, [read])
      }`,
      errors: [{ messageId: 'fetches', data: { path: 'read > readContract' } }],
    },
    {
      // A read in a listener the effect registers, named or written in the registration.
      code: `${react} ${fetchingHelper}
      export const Shortcut = () => {
        useEffect(() => {
          const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'r') void loadNames('a') }
          window.addEventListener('keydown', onKeyDown)
          return () => window.removeEventListener('keydown', onKeyDown)
        }, [])
      }`,
      errors: [{ messageId: 'fetches', data: { path: 'loadNames > fetch' } }],
    },
    {
      code: `${react} ${fetchingHelper}
      export const Focus = () => { useEffect(() => { window.addEventListener('focus', () => { void loadNames('a') }) }, []) }`,
      errors: [{ messageId: 'fetches', data: { path: 'loadNames > fetch' } }],
    },
    {
      // A helper that registers a listener which reads.
      code: `${react} ${fetchingHelper}
      const watchFocus = () => window.addEventListener('focus', () => { void loadNames('a') })
      export const Focus = () => { useEffect(() => { watchFocus() }, []) }`,
      errors: [
        {
          messageId: 'fetches',
          data: { path: 'watchFocus > loadNames > fetch' },
        },
      ],
    },
    {
      // A helper that registers a reading listener, then starts a transaction: the write is named.
      code: `${react} ${fetchingHelper}
      const watchThenRenew = () => { window.addEventListener('focus', () => { void fetch('/names') }); transactionManager.startTransaction({ kind: 'renew' }) }
      export const Renew = () => { useEffect(() => { watchThenRenew() }, []) }`,
      errors: [
        {
          messageId: 'startsWrite',
          data: { path: 'watchThenRenew > startTransaction' },
        },
      ],
    },
    {
      // A listener the effect also calls itself runs in the effect.
      code: `${react} ${fetchingHelper}
      export const Focus = () => {
        useEffect(() => {
          const onFocus = () => { void loadNames('a') }
          onFocus()
          window.addEventListener('focus', onFocus)
          return () => window.removeEventListener('focus', onFocus)
        }, [])
      }`,
      errors: [{ messageId: 'fetches', data: { path: 'loadNames > fetch' } }],
    },
    {
      // A helper the effect calls beside a listener it registers.
      code: `${react} ${fetchingHelper}
      export const Focus = () => {
        useEffect(() => {
          void loadNames('a')
          window.addEventListener('focus', () => undefined)
        }, [])
      }`,
      errors: [{ messageId: 'fetches', data: { path: 'loadNames > fetch' } }],
    },
    {
      // A helper a timer runs, polled from the effect.
      code: `${react} ${fetchingHelper}
      const refreshNames = () => loadNames('me')
      export const Poll = () => { useEffect(() => { const timer = setInterval(refreshNames, 5000); return () => clearInterval(timer) }, []) }`,
      errors: [
        {
          messageId: 'fetches',
          data: { path: 'refreshNames > loadNames > fetch' },
        },
      ],
    },
    {
      code: `${react} ${fetchingHelper}
      const refreshNames = () => loadNames('me')
      export const Later = () => { useEffect(() => { window.setTimeout(refreshNames, 0) }, []) }`,
      errors: [
        {
          messageId: 'fetches',
          data: { path: 'refreshNames > loadNames > fetch' },
        },
      ],
    },
    {
      // getTransaction on a client reads the chain.
      code: `${react}
      const loadTransaction = (hash: string) => publicClient.getTransaction({ hash })
      export const Transaction = ({ hash }: { readonly hash: string }) => { useEffect(() => { void loadTransaction(hash) }, [hash]) }`,
      errors: [
        {
          messageId: 'fetches',
          data: { path: 'loadTransaction > getTransaction' },
        },
      ],
    },
    {
      // A method of a service object.
      code: `${react}
      const chain = { latest: () => publicClient.getBlockNumber() }
      export const Block = () => { useEffect(() => { void chain.latest() }, []) }`,
      errors: [
        { messageId: 'fetches', data: { path: 'latest > getBlockNumber' } },
      ],
    },
    {
      code: `${react}
      function startNext(step: string) { return transactionManager.startTransaction({ step }) }
      export const Flow = ({ status }: { readonly status: string }) => {
        useEffect(() => { if (status === 'success') startNext('second') }, [status])
      }`,
      errors: [
        {
          messageId: 'startsWrite',
          data: { path: 'startNext > startTransaction' },
        },
      ],
    },
    {
      // A request that sends, through a helper.
      code: `${react}
      const verify = (address: string) => fetch('/verify/' + address, { method: 'POST' })
      export const Verify = ({ address }: { readonly address: string }) => { useEffect(() => { void verify(address) }, [address]) }`,
      errors: [{ messageId: 'sendsRequest', data: { path: 'verify > fetch' } }],
    },
    {
      // A read sent with an explicit GET is a read.
      code: `${react}
      const load = () => window.fetch('/names', { method: 'GET' })
      export const Load = () => { useEffect(() => { void load() }, []) }`,
      errors: [{ messageId: 'fetches', data: { path: 'load > fetch' } }],
    },
    {
      code: `${react}
      const ping = () => { const request = new XMLHttpRequest(); request.open('GET', '/ping'); request.send() }
      export const Ping = () => { useEffect(() => { ping() }, []) }`,
      errors: [
        { messageId: 'fetches', data: { path: 'ping > new XMLHttpRequest' } },
      ],
    },
    {
      // Three helpers deep is the limit followed.
      code: `${react} ${fetchingHelper}
      const one = () => loadNames('a')
      const two = () => one()
      export const Deep = () => { useEffect(() => { void two() }, []) }`,
      errors: [
        {
          messageId: 'fetches',
          data: { path: 'two > one > loadNames > fetch' },
        },
      ],
    },
  ],
})
