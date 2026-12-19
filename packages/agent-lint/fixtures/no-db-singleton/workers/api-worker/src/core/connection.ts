declare const drizzle: (url: string) => unknown
declare const getDatabase: (env: { readonly DATABASE_URL: string }) => unknown
declare const env: { readonly DATABASE_URL: string }

export const db = drizzle(env.DATABASE_URL) // expect: no-db-singleton
const shared = getDatabase(env) // expect: no-db-singleton

// Built per call, inside a function: passes.
export const connect = (bindings: { readonly DATABASE_URL: string }) => drizzle(bindings.DATABASE_URL)
export function open(bindings: { readonly DATABASE_URL: string }) {
  return getDatabase(bindings)
}
export const all = [shared]

// A static field lives as long as the module; a field built per instance passes.
export class Store {
  static readonly connection = getDatabase(env) // expect: no-db-singleton
  readonly perInstance = getDatabase(this.bindings)
  constructor(private readonly bindings: { readonly DATABASE_URL: string }) {}
}
