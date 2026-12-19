import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noEscapingRejection } from '../../rules/noEscapingRejection.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      projectService: true,
      tsconfigRootDir: join(
        import.meta.dirname,
        '..',
        'rule-fixtures',
        'no-escaping-rejection',
      ),
    },
  },
})

const imports = `
import { err, fromAsyncThrowable, fromPromise, ok, okAsync, type Result, type ResultAsync } from 'neverthrow'
import { type PublicClient } from 'viem'
import { getBlock } from 'viem/actions'
import { getName } from '@ensdomains/ensjs/public'
import { type Database } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { type Config, writeContract } from '@wagmi/core'
declare const client: PublicClient
import type { FundingSource, Loader } from './other-package/source'
declare const config: Config
declare const db: Database
declare const url: string
const toError = (cause: unknown) => new Error('failed', { cause })
`

const unlifted = (source: string) => ({
  messageId: 'unlifted' as const,
  data: { source },
})

ruleTester.run('no-escaping-rejection', noEscapingRejection, {
  valid: [
    // Lifted where the call is made.
    `${imports} export const a = async () => (await fromPromise(fetch(url), toError)).isOk()`,
    `${imports} export function* b() { const n = yield* fromPromise(client.readContract({ functionName: 'x' }), toError); return n }`,
    // A function a library expects to throw.
    `${imports} export const c = { queryFn: async () => (await fetch(url)).status }`,
    `${imports} const load = async () => client.readContract({ functionName: 'x' }); export const d = { queryFn: load }`,
    // Caught in place.
    `${imports} export const e = async () => { try { return await fetch(url) } catch { return null } }`,
    `${imports} export const f = async () => await fetch(url).catch(() => null)`,
    `${imports} export const g = async () => await fetch(url).then((response) => response, () => null)`,
    // A helper whose promise the same file lifts, followed through calls, returns, map and Promise.all.
    `${imports} const load = async () => { const response = await fetch(url); return response.status }; export const h = () => fromPromise(load(), toError)`,
    `${imports} export const i = (ids: ReadonlyArray<bigint>) => fromPromise(Promise.all(ids.map(async (blockNumber) => (await getBlock(client, { blockNumber })).timestamp)), toError)`,
    `${imports} const inner = async () => await getName(client, { address: '0x' }); const outer = async () => { const name = await inner(); return name }; export const j = () => fromPromise(outer(), toError)`,
    `${imports} async function load(address: \`0x\${string}\`) { return await getName(client, { address }) } export const w = () => fromPromise(load('0x'), toError)`,
    // A cached promise started in place runs as part of the function around it.
    `${imports} const cache = new Map<string, Promise<number>>(); const load = (key: string): Promise<number> => { const cached = cache.get(key); if (cached) return cached; const resolution = (async () => (await fetch(url)).status)(); cache.set(key, resolution); return resolution }; const outer = (key: string): Promise<number> => { const resolution = (async () => (await load(key)) + 1)(); return resolution }; export const y = () => fromPromise(outer('a'), toError)`,
    // A helper that calls itself: its own call leaves through its own promise.
    `${imports} const poll = async (attempt: number): Promise<Response> => { const response = await fetch(url); return response.ok || attempt > 2 ? response : poll(attempt + 1) }; export const x = () => fromPromise(poll(0), toError)`,
    `${imports} export const k = fromAsyncThrowable(async () => await fetch(url), toError)`,
    `${imports} const load = async () => await fetch(url); export const l = () => load().catch(() => null)`,
    `${imports} export const m = async (ids: ReadonlyArray<bigint>) => await Promise.allSettled(ids.map(async (blockNumber) => await getBlock(client, { blockNumber })))`,
    // A function typed as fetch keeps fetch's contract.
    `${imports} export const n: typeof fetch = async (input, init) => await fetch(input, init)`,
    // drizzle.md: a plain Hono handler may await its database.
    `${imports} export const p = new Hono().get('/', async (context) => { const database = context.var.db; return await database.select().from('names') })`,
    `${imports} const save = async (database: Database) => await database.select().from('names'); export const q = new Hono().get('/', async (context) => { await save(context.var.db); return null })`,
    // Nothing that rejects.
    `${imports} export const r = async () => { const result = await okAsync(1); return result.isOk() }`,
    `${imports} export const s = async () => await Promise.resolve(1)`,
    // A ResultAsync, and a callback whose type its callee chooses.
    `${imports} export const t = (): ResultAsync<number, Error> => okAsync(1)`,
    `${imports} declare const withDeadline: <T>(run: () => Promise<T>) => Promise<T>; export const u = () => fromPromise(withDeadline(async () => okAsync(1)), toError)`,
    `${imports} export const v = fromAsyncThrowable(async (): Promise<Result<number, Error>> => ok(1), toError)`,
    `${imports} declare const withDeadline: <T>(run: () => Promise<T>) => Promise<T>; export const w = (): ResultAsync<Result<number, Error>, Error> => fromPromise(withDeadline(async (): Promise<Result<number, Error>> => ok(1)), toError)`,
    `${imports} declare const bounded: <P extends Promise<unknown>>(run: () => P) => P; export const x = (): ResultAsync<Result<number, Error>, Error> => fromPromise(bounded(async (): Promise<Result<number, Error>> => ok(1)), toError)`,
    // A wagmi action, a body read or a clipboard call whose rejection goes to a caller.
    `${imports} export const approve = async () => await writeContract(config, { functionName: 'x' })`,
    `${imports} export const read = async (response: Response) => await response.json()`,
    `${imports} export const copy = async (text: string) => { await navigator.clipboard.writeText(text) }`,
    // Thrown away, but lifted, caught, settled or in a library callback first.
    `${imports} const approve = async () => await writeContract(config, { functionName: 'x' }); export const a2 = () => { void fromPromise(approve(), toError) }`,
    `${imports} export const b2 = (text: string) => { void (async () => { await navigator.clipboard.writeText(text).catch(() => undefined) })() }`,
    `${imports} export const c2 = (text: string) => { void (async () => { try { await navigator.clipboard.writeText(text) } catch { return } })() }`,
    `${imports} const copy = async (text: string) => { await navigator.clipboard.writeText(text) }; export const d2 = (text: string) => { void Promise.allSettled([copy(text)]) }`,
    `${imports} export const e2 = { mutationFn: async () => await writeContract(config, { functionName: 'x' }) }`,
    // Thrown away, but not a Response: a Request, Hono's request.
    `${imports} const read = async (request: Request) => await request.json(); export const f2 = (request: Request) => { void read(request) }`,
    `${imports} const read = async (context: Context) => await context.req.json(); export const g2 = (context: Context) => { void read(context) }`,
    // A member of another package's interface that returns a plain Promise: that package calls it.
    `${imports} export const source = (): Pick<FundingSource, 'ensureAllowance'> => ({ ensureAllowance: async (amount) => { if ((await client.readContract({ functionName: 'x' })) < amount) return } })`,
    `${imports} const approve = async () => { await client.readContract({ functionName: 'x' }) }; export const named = { ensureAllowance: approve } satisfies Pick<FundingSource, 'ensureAllowance'>`,
    // A component of ours may await its on… prop and catch the failure.
    {
      code: `${imports} declare const ConfirmDialog: (props: { readonly onConfirm: () => Promise<void> }) => null; const approve = async () => { await writeContract(config, { functionName: 'x' }) }; export const Named = () => <ConfirmDialog onConfirm={approve} />; export const Inline = () => <ConfirmDialog onConfirm={async () => { await writeContract(config, { functionName: 'x' }) }} />`,
      filename: 'react.tsx',
    },
    // A function named in a useCallback dependency array is not called there.
    {
      code: `${imports} declare const useCallback: <T>(callback: T, deps: ReadonlyArray<unknown>) => T; export const Copy = ({ value }: { readonly value: string }) => { const copyText = useCallback(async (text: string) => { await navigator.clipboard.writeText(text) }, []); const handleClick = useCallback(async () => { try { await copyText(value) } catch { return } }, [copyText, value]); return <button type="button" onClick={handleClick}>Copy</button> }`,
      filename: 'react.tsx',
    },
  ],
  invalid: [
    {
      code: `${imports} export const a = async () => { const response = await fetch(url); return response.status }`,
      errors: [unlifted('fetch')],
    },
    {
      code: `${imports} export const b = async () => await client.readContract({ functionName: 'x' })`,
      errors: [unlifted('a viem action')],
    },
    {
      code: `${imports} export const c = async (blockNumber: bigint) => (await getBlock(client, { blockNumber })).timestamp`,
      errors: [unlifted('a viem action')],
    },
    {
      code: `${imports} export const d = async () => await getName(client, { address: '0x' })`,
      errors: [unlifted('an ENSjs action')],
    },
    {
      // A service, outside a Hono handler.
      code: `${imports} export const e = async (database: Database) => await database.select().from('names').where('x')`,
      errors: [unlifted('a Drizzle query')],
    },
    {
      code: `${imports} const query = db.select().from('names'); export const f = async () => await query`,
      errors: [unlifted('a Drizzle query')],
    },
    {
      // Inside a generator the database call is lifted too.
      code: `${imports} export const g = async function* (context: Context) { const rows = await context.var.db.select().from('names'); return rows }`,
      errors: [unlifted('a Drizzle query')],
    },
    {
      // A finally does not catch.
      code: `${imports} export const h = async () => { try { return await fetch(url) } finally { console.log('done') } }`,
      errors: [unlifted('fetch')],
    },
    {
      // The try is around the loop, not around the promises it starts.
      code: `${imports} export const i = (ids: ReadonlyArray<bigint>) => { try { ids.forEach(async (blockNumber) => { await getBlock(client, { blockNumber }) }) } catch { return null } }`,
      errors: [unlifted('a viem action')],
    },
    {
      code: `${imports} export const j = async () => await fetch(url).then((response) => response.json())`,
      errors: [unlifted('fetch')],
    },
    {
      // Its only caller lets the rejection through.
      code: `${imports} const load = async () => await fetch(url); export const k = async () => { const response = await load(); return response.ok }`,
      errors: [unlifted('fetch')],
    },
    {
      code: `${imports} export const l = async (): Promise<Result<number, Error>> => ok(1)`,
      errors: [{ messageId: 'promiseResult' }],
    },
    {
      // A callback whose return type the author chooses: .map's U.
      code: `${imports} declare const ids: readonly string[]; export const all = () => ids.map(async (id): Promise<Result<string, Error>> => ok(id))`,
      errors: [{ messageId: 'promiseResult' }],
    },
    {
      // A parameter that takes a value or a promise: a ResultAsync fits it.
      code: `${imports} declare const later: <T>(run: () => T | Promise<T>) => void; later(async (): Promise<Result<number, Error>> => ok(1))`,
      errors: [{ messageId: 'promiseResult' }],
    },
    {
      code: `${imports} export async function m() { return err(new Error('no')) }`,
      errors: [{ messageId: 'promiseResult' }],
    },
    {
      code: `${imports} export const n = async () => okAsync(1)`,
      errors: [{ messageId: 'promiseResult' }],
    },
    {
      // A service handed the context is not the route level.
      code: `${imports} export const o = async (context: Context) => await context.var.db.select().from('names')`,
      errors: [unlifted('a Drizzle query')],
    },
    {
      // One caller lifts it, the other lets the rejection through.
      code: `${imports} const load = async () => await fetch(url); export const p = () => fromPromise(load(), toError); export const q = async () => { const response = await load(); return response.ok }`,
      errors: [unlifted('fetch')],
    },
    {
      // A call of itself whose promise is thrown away.
      code: `${imports} const poll = async (): Promise<void> => { await fetch(url); void poll() }; export const r = () => fromPromise(poll(), toError)`,
      errors: [unlifted('fetch')],
    },
    {
      // forEach throws away each callback's promise, inside a lifted helper too.
      code: `${imports} const load = async (ids: ReadonlyArray<bigint>) => { ids.forEach(async (blockNumber) => { await getBlock(client, { blockNumber }) }) }; export const s = () => fromPromise(load([]), toError)`,
      errors: [unlifted('a viem action')],
    },
    {
      // A function called in place whose promise is thrown away.
      code: `${imports} const load = async () => { void (async () => { await fetch(url) })() }; export const t = () => fromPromise(load(), toError)`,
      errors: [unlifted('fetch')],
    },
    {
      // The same function, bound to no interface.
      code: `${imports} export const ensureAllowance = async () => { await client.readContract({ functionName: 'x' }) }`,
      errors: [unlifted('a viem action')],
    },
    {
      // An interface of the same package.
      code: `${imports} interface LocalSource { readonly ensureAllowance: () => Promise<void> }; export const local: LocalSource = { ensureAllowance: async () => { await client.readContract({ functionName: 'x' }) } }`,
      errors: [unlifted('a viem action')],
    },
    {
      // A member typed as returning a Result.
      code: `${imports} export const checked: Pick<FundingSource, 'check'> = { check: async () => ok(await client.readContract({ functionName: 'x' })) }`,
      errors: [{ messageId: 'promiseResult' }, unlifted('a viem action')],
    },
    {
      // A member whose promise the implementer chooses.
      code: `${imports} export const loader: Loader<bigint> = { load: async () => await client.readContract({ functionName: 'x' }) }`,
      errors: [unlifted('a viem action')],
    },
    {
      code: `${imports} const approve = async () => await writeContract(config, { functionName: 'x' }); export const u = () => { void approve() }`,
      errors: [unlifted('a wagmi action')],
    },
    {
      code: `${imports} const read = async (response: Response) => await response.json(); export const v = (response: Response) => { read(response) }`,
      errors: [unlifted('Response.json')],
    },
    {
      code: `${imports} export const w = (texts: ReadonlyArray<string>) => texts.forEach(async (text) => { await navigator.clipboard.writeText(text) })`,
      errors: [unlifted('the clipboard')],
    },
    {
      // A handler React calls and throws the promise of away.
      code: `${imports} declare const useCallback: <T>(callback: T, deps: ReadonlyArray<unknown>) => T; export const Copy = ({ text }: { readonly text: string }) => { const copy = useCallback(async () => { await navigator.clipboard.writeText(text) }, [text]); return <button type="button" onClick={copy}>Copy</button> }`,
      filename: 'react.tsx',
      errors: [unlifted('the clipboard')],
    },
    {
      // The body read on an awaited fetch is reported once, as fetch.
      code: `${imports} export const x = () => { void (async () => (await (await fetch(url)).json()) as unknown)() }`,
      errors: [unlifted('fetch')],
    },
  ],
})
