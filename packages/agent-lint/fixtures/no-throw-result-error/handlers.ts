type Outcome = {
  isErr(): boolean
  isOk(): boolean
  error: Error
  value: number
  match<T>(ok: (value: number) => T, fail: (error: Error) => T): T
  mapErr(fail: (error: Error) => Error): Outcome
  orElse(fail: (error: Error) => Outcome): Outcome
  _unsafeUnwrap(): number
  _unsafeUnwrapErr(): Error
}
declare const result: Outcome
declare const maybe: Outcome | undefined
declare const state: { status: 'error' | 'ok'; error: Error }
declare class LoadFailed extends Error {
  constructor(options: { cause: Error })
}

export function viaElse(): number {
  if (result.isOk()) {
    return result.value
  } else {
    throw result.error // expect: no-throw-result-error
  }
}

export function afterGuard(): number {
  if (result.isOk()) return result.value
  throw result.error // expect: no-throw-result-error
}

export const rethrown = result.match(
  (value) => value,
  (error) => {
    throw error // expect: no-throw-result-error
  },
)

export const wrapped = maybe?.match(
  (value) => value,
  (error) => {
    throw new LoadFailed({ cause: error }) // expect: no-throw-result-error
  },
)

export const mapped = result.mapErr((error) => {
  if (error.message === '') throw error // expect: no-throw-result-error
  return error
})

export const recovered = result.orElse(function (error) {
  throw error // expect: no-throw-result-error
})

export const unwrapped = result._unsafeUnwrap() // expect: no-throw-result-error
export const unwrappedError = maybe?._unsafeUnwrapErr() // expect: no-throw-result-error

// Near misses: a throw in the success handler, a throw in a function the failure
// handler only builds, a string's match, a value that is not a Result.
export const checked = result.match(
  (value) => {
    if (value < 0) throw new RangeError('negative')
    return value
  },
  (error) => error.message,
)
export const deferred = result.match(
  () => () => undefined,
  (error) => () => {
    throw error
  },
)
export const word = 'abc'.match(/a/u)
export function notAResult(): never {
  if (state.status === 'error') throw state.error
  throw new Error('unreachable')
}
export const kept = result.match(
  (value) => value,
  () => 0,
)
