declare const createQueryKey: (name: string, params: object) => unknown
export const a = { queryKey: ['profile', 'x'], queryFn: () => 1 } // expect: no-literal-query-keys
export const b = { queryKey: ['profile', 'x'] as const, queryFn: () => 1 } // expect: no-literal-query-keys
export const prefix = { queryKey: ['profile'] } // expect: no-literal-query-keys
export const c = { queryKey: createQueryKey('profile', { name: 'x' }), queryFn: () => 1 }
declare const queryClient: {
  getQueryData: (key: unknown) => unknown
  setQueryData: (key: unknown, value: unknown) => unknown
  getQueryState: (key: unknown) => unknown
  setQueriesData: (filters: unknown, value: unknown) => unknown
  invalidateQueries: (filters: unknown) => unknown
}
declare const profileQueryKey: (params: { readonly name: string }) => unknown
export const queryKey = ['migration-gas-estimate', { owner: 'x' }] as const // expect: no-literal-query-keys
export const namesQueryKey = ['names', 'x'] // expect: no-literal-query-keys
export const cached = queryClient.getQueryData(['names', 'x']) // expect: no-literal-query-keys
queryClient.setQueryData(['profile', { name: 'x' }], 1) // expect: no-literal-query-keys
export const state = queryClient.getQueryState(['names', 'x'] as const) // expect: no-literal-query-keys
queryClient.setQueriesData(['names', 'x'], 1) // expect: no-literal-query-keys
export const prefixQueryKey = ['names'] // expect: no-literal-query-keys
export const sortKey = ['name', 'expiry']
export const viaFactory = queryClient.getQueryData(profileQueryKey({ name: 'x' }))
export const scopeOnly = queryClient.getQueryData(['names']) // expect: no-literal-query-keys
queryClient.invalidateQueries({ queryKey: ['names'] }) // expect: no-literal-query-keys
export const satisfied = { queryKey: ['names', 'x'] satisfies ReadonlyArray<string> } // expect: no-literal-query-keys
export const group = queryClient.setQueriesData(['names'], 1) // expect: no-literal-query-keys
declare const namesKeyFunction: { readonly key: string }
export const fromParams = { queryFn: ({ queryKey: [{ name }] }: { readonly queryKey: readonly [{ readonly name: string }] }) => name }
export const byName = { predicate: (query: { readonly queryKey: ReadonlyArray<unknown> }) => query.queryKey[0] === namesKeyFunction.key }
export const notAKey = { sortKey: ['name'] }
