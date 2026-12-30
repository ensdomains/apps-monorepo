declare function ResultFn<T>(fn: () => AsyncGenerator<unknown, T, unknown>): () => Promise<T>
declare function fromPromise<T>(p: Promise<T>): any
declare const p: Promise<number>


export const bad = ResultFn(async function* () {
  try { // expect: no-try-in-resultfn
    const n = yield* fromPromise(p)
    return n
  } catch {
    return 0
  }
})


export const good = ResultFn(async function* () {
  const n = yield* fromPromise(p)
  return n
})


export const plain = () => {
  try {
    return JSON.parse('1')
  } catch {
    return null
  }
}

declare const load: () => { isErr(): boolean; isOk(): boolean; value: number }
declare function ok<T>(value: T): { readonly value: T }
declare function err<E>(error: E): { readonly error: E }
declare const ping: () => Promise<void>

// A try in any function that also handles a Result: flagged.
export const arrow = async () => {
  const result = load()
  try { // expect: no-try-in-resultfn
    await ping()
  } catch {
    return 0
  }
  return result.isErr() ? 0 : result.value
}

export function declared() {
  try { // expect: no-try-in-resultfn
    return ok(JSON.parse('1'))
  } catch (error) {
    return err(error)
  }
}

export const options = {
  queryKey: ['a'],
  async queryFn() {
    try { // expect: no-try-in-resultfn
      const r = load()
      return r.isOk() ? r.value : 0
    } catch {
      return 0
    }
  },
}

export class Store {
  read() {
    try { // expect: no-try-in-resultfn
      return load().isErr()
    } catch {
      return false
    }
  }
}

// A try whose function touches no Result, while a nested callback does: allowed.
export const nested = async () => {
  const results = [1, 2].map((n) => ok(n))
  try {
    await ping()
  } catch {
    return []
  }
  return results
}

// A queryFn property is reported by no-try-in-query-fn instead.
export const property = {
  queryFn: async () => {
    try {
      return load().isErr()
    } catch {
      return false
    }
  },
}

// String match with one argument is not a Result.
export const text = (value: string) => {
  try {
    return value.match(/a/u)
  } catch {
    return null
  }
}
