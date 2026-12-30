declare function ResultFn<T>(body: () => T): () => T
declare function err<E>(error: E): { readonly error: E }
declare function ok<T>(value: T): { readonly value: T }
declare const pending: Promise<number>
declare const source: { readonly pending: Promise<number> }
declare const list: ReadonlyArray<number>

// yield* await of any value, not only of a call.
export async function* awaitsAValue() {
  const value = yield* await pending // expect: no-yield-await
  const other = yield* await source.pending // expect: no-yield-await
  return [value, other]
}

// Inside a ResultFn generator a failure is yielded, not returned.
export const load = ResultFn(async function* () {
  if (list.length === 0) return err(new Error('empty')) // expect: no-yield-await
  if (list.length > 9) {
    return err( // expect: no-yield-await
      new Error('too many'),
    )
  }
  return ok(list)
})

export const loadSync = ResultFn(function* () {
  if (list.length === 0) return err(new Error('empty')) // expect: no-yield-await
  return ok(list)
})

// A function nested in the generator is outside it.
export const nested = ResultFn(async function* () {
  const check = (value: number) => {
    if (value < 0) return err(new Error('negative'))
    return ok(value)
  }
  function inner() {
    return err(new Error('inner'))
  }
  return ok([check, inner])
})

// Outside a generator return err(...) is the form.
export const plain = (value: number) => {
  if (value < 0) return err(new Error('negative'))
  return ok(value)
}

// A test of the runner may return an Err to check what the runner does with it.
declare const it: (name: string, body: () => void) => void
it('passes a returned Err through', () => {
  const run = ResultFn(function* () {
    return err('required')
  })
  return run
})
