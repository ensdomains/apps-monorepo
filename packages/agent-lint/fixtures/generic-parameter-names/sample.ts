export type Pair<K, V> = readonly [K, V]
export type Triple<A, B, C> = readonly [A, B, C] // expect: generic-parameter-names
export type Named<TData, TError, TVariables> = readonly [TData, TError, TVariables]
export type Mixed<TData, E, TVariables> = readonly [TData, E, TVariables] // expect: generic-parameter-names
export type Unprefixed<TData, Error, TVariables> = readonly [TData, Error, TVariables] // expect: generic-parameter-names
export type WithBareT<T, TError, TVariables> = readonly [T, TError, TVariables] // expect: generic-parameter-names
export const pick = <K extends string, V, R>(key: K, value: V, read: (value: V) => R): R => // expect: generic-parameter-names
  read(value)
export const pickNamed = <TKey extends string, TValue, TResult>(
  key: TKey,
  value: TValue,
  read: (value: TValue) => TResult,
): TResult => read(value)
export function first<T>(values: ReadonlyArray<T>): T | undefined {
  return values[0]
}
export type Indexed<T1, T2, T3> = readonly [T1, T2, T3]
declare module 'library' {
  interface Store<State, Action, Extra> {
    readonly state: State
    readonly action: Action
    readonly extra: Extra
  }
}
declare global {
  interface Registry<Key, Value, Meta> {
    readonly entry: readonly [Key, Value, Meta]
  }
}
