declare function ok<T>(value: T): { readonly value: T }
declare function err<E>(error: E): { readonly error: E }

// The conversion helper is where a thrown error becomes a Result: allowed.
export function fromSync<T, E>(body: () => T, errorFn: (e: unknown) => E) {
  try {
    return ok(body())
  } catch (e) {
    return err(errorFn(e))
  }
}
