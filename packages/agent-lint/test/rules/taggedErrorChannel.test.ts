import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { taggedErrorChannel } from '../../rules/taggedErrorChannel.ts'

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

const errors = `
import {
  err,
  errAsync,
  fromPromise,
  fromThrowable,
  ok,
  okAsync,
  Result,
  ResultAsync,
  type Err,
} from 'neverthrow'
class NotFoundError extends Error { readonly _tag = 'NotFoundError' as const }
class NetworkError extends Error { readonly _tag = 'NetworkError' as const }
class PlainError extends Error {
  *[Symbol.iterator](): Generator<Err<never, this>, Result<never, this>> {
    return yield err(this)
  }
}
declare const load: Promise<number>
declare const parse: (text: string) => number
`

// A tagged error that wraps a failure as its cause.
const loadError = `class LoadError extends Error { readonly _tag = 'LoadError' as const; constructor(readonly options: { value: number | null; cause: unknown }) { super() } }`

const untagged = (types: string) => ({
  messageId: 'untagged' as const,
  data: { types },
})

ruleTester.run('tagged-error-channel', taggedErrorChannel, {
  valid: [
    `${errors} export const a = err(new NotFoundError())`,
    `${errors} export const b = errAsync(new NetworkError())`,
    `${errors} export const c = fromPromise(load, () => new NetworkError())`,
    `${errors} export const d = fromThrowable(parse, () => new NotFoundError())`,
    `${errors} export const e = ok(1).mapErr(() => new NotFoundError())`,
    `${errors} export const f = (found: boolean) => found ? ok(1) : err(found ? new NotFoundError() : new NetworkError())`,
    `${errors} export const g = (): Result<number, NotFoundError | NetworkError> => ok(1)`,
    `${errors} export const h = okAsync(1)`,
    `${errors} export const i = ok<number, NotFoundError>(1)`,
    `${errors} export const j = { _tag: 'Plain' as const }; export const k = err(j)`,
    // A tagged plain object is a tagged error too.
    `${errors} export const l: ResultAsync<number, { readonly _tag: 'Gone' }> = okAsync(1)`,
    // A type parameter says nothing about the channel; its constraint does.
    `${errors} export const m = <E,>(error: E) => err(error)`,
    `${errors} export const n = <E extends NotFoundError>(error: E) => err(error)`,
    `${errors} export const o = (input: Result<number, never>) => input`,
    // plugin/tagged-errors reports these two forms.
    `${errors} export const p = (): Result<number, Error> => ok(1)`,
    `${errors} export const q = (): ResultAsync<number, string> => okAsync(1)`,
    // A type alias is checked where it is declared, not where it is used.
    `${errors} type Loaded = Result<number, NotFoundError>; export const r = (): Loaded => ok(1)`,
    // A yield* of something that is not an error is not an error channel.
    'export function* s() { yield* [1, 2] }',
    `${errors} export function* t() { yield* new (class Tagged extends PlainError { readonly _tag = 'Tagged' as const })() }`,
    // A failure mapped to an empty value says only that it failed.
    `${errors} export const v = fromPromise(load, () => null).orElse(() => okAsync(0))`,
    `${errors} export const w = fromThrowable(parse, () => false)("1").unwrapOr(0)`,
    `${errors} export const x = (): Result<number, undefined> => ok(1)`,
    // A Result used up where it is made: its error reaches no caller.
    `${errors} export const used1 = fromThrowable(parse)('1').isOk()`,
    `${errors} export const used2 = fromPromise(load, (cause) => cause).match(() => 1, () => 0)`,
    `${errors} export const used3 = Result.fromThrowable(parse)('1').map((n) => n + 1).unwrapOr(0)`,
    `${errors} export const used4 = async () => { const result = await fromPromise(load, (cause) => cause); return result.isOk() ? result.value : 0 }`,
    `${errors} const safeParse = fromThrowable(parse); export const used5 = (text: string) => safeParse(text).unwrapOr(0)`,
    `${errors} export const used6 = fromPromise(load, () => 'failed').mapErr(() => new NetworkError())`,
    // Types written to match any Result.
    `${errors} export type InferOk<R> = R extends Result<infer T, unknown> ? T : never`,
    `${errors} export const y = <R extends ResultAsync<number, unknown>>(result: R) => result`,
    `${errors} export type InferErr<R> = R extends Result<unknown, infer E> ? E : never; export const z = <R extends Result<number, NotFoundError>>(): Result<number, InferErr<R>> => ok(1)`,
    // A generic helper's envelope carries its caller's error, which the helper does not choose.
    `${errors} type Failure<E> = Readonly<{ error: E; cursor: string | undefined }>; export const env1 = <E,>(error: E) => errAsync({ error, cursor: undefined })`,
    `${errors} type Failure<E> = Readonly<{ error: E; cursor: string | undefined }>; export const env2 = <E,>(read: ResultAsync<number, E>): ResultAsync<number, Failure<E>> => read.mapErr((error) => ({ error, cursor: 'next' }))`,
    `${errors} type Failure<E> = Readonly<{ error: E; cursor: string | undefined }>; export const env3 = <E,>(error: E) => okAsync<number, Failure<E>>(1)`,
    // A read error wrapped as the cause of a tagged error is used up.
    `${errors} ${loadError} export const cause1 = async () => { const body = await fromPromise(load, (cause) => cause); const value = body.unwrapOr(null); return err(new LoadError({ value, cause: body.isErr() ? body.error : undefined })) }`,
    // A Result returned from an andThen or orElse callback is used up when the outer chain is.
    `${errors} export const joined1 = (text: string) => fromThrowable(parse, () => new NotFoundError())(text).andThen((n) => fromThrowable(() => n * 2, (error) => error)()).match(() => 1, () => 0)`,
    `${errors} export const joined2 = (text: string) => fromThrowable(parse, () => new NotFoundError())(text).orElse(() => { return fromThrowable(() => parse('0'), (error) => error)() }).unwrapOr(0)`,
    // Not neverthrow's err.
    `const err = (message: string) => message; export const u = err('no')`,
  ],
  invalid: [
    {
      code: `${errors} export const a = err(new Error('no'))`,
      errors: [untagged('Error')],
    },
    {
      code: `${errors} export const b = errAsync('failed')`,
      errors: [untagged('string')],
    },
    {
      code: `${errors} export const c = fromPromise(load, () => 'failed')`,
      errors: [untagged('string')],
    },
    {
      // A block-bodied mapper: the error type is inferred from its return.
      code: `${errors} export const d = fromPromise(load, () => { return 'failed' })`,
      errors: [untagged('string')],
    },
    {
      code: `${errors} export const e = ResultAsync.fromPromise(load, (cause) => cause)`,
      errors: [untagged('unknown')],
    },
    {
      code: `${errors} export const f = fromThrowable(parse)`,
      errors: [untagged('unknown')],
    },
    {
      code: `${errors} export const g = Result.fromThrowable(parse, () => new TypeError('bad'))`,
      errors: [untagged('TypeError')],
    },
    {
      code: `${errors} export const h = ok(1).mapErr(() => 'mapped')`,
      errors: [untagged('string')],
    },
    {
      code: `${errors} export const i = (found: boolean) => err(found ? new NotFoundError() : new Error('no'))`,
      errors: [untagged('Error')],
    },
    {
      code: `${errors} export const j = (cause: unknown) => errAsync(cause)`,
      errors: [untagged('unknown')],
    },
    {
      code: `${errors} export const k = ok<number, string>(1)`,
      errors: [untagged('string')],
    },
    {
      code: `${errors} export const l = (): Result<number, NotFoundError | Error> => ok(1)`,
      errors: [untagged('Error')],
    },
    {
      code: `${errors} type Loaded = ResultAsync<number, 'missing' | 'offline'>; export const m = (): Loaded => okAsync(1)`,
      errors: [untagged('"missing" | "offline"')],
    },
    {
      code: `${errors} export const n = (): Err<number, PlainError> => err(new PlainError())`,
      errors: [untagged('PlainError'), untagged('PlainError')],
    },
    {
      code: `${errors} export const o = <E extends Error>(error: E) => err(error)`,
      errors: [untagged('Error')],
    },
    {
      code: `${errors} export function* p() { yield* new PlainError('no') }`,
      errors: [untagged('PlainError')],
    },
    {
      // The error is read, so it reaches the reader.
      code: `${errors} export const r = async () => { const result = await fromPromise(load, (cause) => cause); return result.isErr() ? result.error : 0 }`,
      errors: [untagged('unknown')],
    },
    {
      // A made function whose Result is returned to callers.
      code: `${errors} const safeParse = fromThrowable(parse); export const s = (text: string) => safeParse(text)`,
      errors: [untagged('unknown')],
    },
    {
      // map passes the error on to the caller.
      code: `${errors} export const t = () => fromThrowable(parse)('1').map((n) => n + 1)`,
      errors: [untagged('unknown')],
    },
    {
      code: `${errors} export const q = (): Promise<Result<number, unknown>> => Promise.resolve(ok(1))`,
      errors: [untagged('unknown')],
    },
    {
      // An envelope whose error is chosen here is still checked.
      code: `${errors} export const env4 = (cursor: string) => errAsync({ error: 'stopped', cursor })`,
      errors: [untagged('{ error: string; cursor: string; }')],
    },
    {
      // A read error that enters another channel is reported there.
      code: `${errors} export const cause2 = async () => { const body = await fromPromise(load, (cause) => cause); return body.isErr() ? err(body.error) : ok(1) }`,
      errors: [untagged('unknown')],
    },
    {
      // A read error thrown on, or carried in an untagged object, reaches the caller.
      code: `${errors} export const cause3 = async () => { const body = await fromPromise(load, (cause) => cause); if (body.isErr()) throw body.error; return body.value }`,
      errors: [untagged('unknown')],
    },
    {
      code: `${errors} export const cause4 = async () => { const body = await fromPromise(load, (cause) => cause); return body.isErr() ? { failure: body.error } : body.value }`,
      errors: [untagged('unknown')],
    },
    {
      // Passed to a helper that is not neverthrow's err: the helper's channel is not checked here.
      code: `${errors} const fail = (cause: unknown) => err({ cause }); export const cause5 = async () => { const body = await fromPromise(load, (cause) => cause); return body.isErr() ? fail(body.error) : ok(body.value) }`,
      errors: [untagged('{ cause: unknown; }'), untagged('unknown')],
    },
    {
      // The outer chain is returned, so the callback's error reaches the caller.
      code: `${errors} export const joined3 = (text: string) => fromThrowable(parse, () => new NotFoundError())(text).andThen((n) => fromThrowable(() => n * 2, (error) => error)())`,
      errors: [untagged('unknown')],
    },
    {
      // map keeps the callback's Result as a value, not as the chain's error.
      code: `${errors} export const joined4 = ok(1).map(() => fromThrowable(parse)('1')).match(() => 1, () => 0)`,
      errors: [untagged('unknown')],
    },
  ],
})
