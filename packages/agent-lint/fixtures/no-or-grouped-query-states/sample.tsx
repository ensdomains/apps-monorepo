declare const a: { readonly isLoading: boolean; readonly isError: boolean; readonly error: Error | null }
declare const b: { readonly isLoading: boolean; readonly isError: boolean; readonly error: Error | null }
declare const c: { readonly isError: boolean } | undefined
declare const d: { readonly isError: boolean; readonly error: Error | null } | undefined
declare const e: { readonly isError: boolean; readonly data?: { readonly error?: string } }
declare const ab: { readonly error: Error | null }
declare const saveMutation: { readonly error: Error | null }
declare const deleteMutation: { readonly error: Error | null }
export const failed = a.error || b.error // expect: no-or-grouped-query-states
export const broken = a.isError || b.isError // expect: no-or-grouped-query-states
export const loading = a.isLoading || b.isLoading
export const mutating = saveMutation.error || deleteMutation.error
export const optional = c?.isError || d?.isError // expect: no-or-grouped-query-states
export const halfOptional = a.isError || d?.isError // expect: no-or-grouped-query-states
export const mixed = a.isError || b.error // expect: no-or-grouped-query-states
export const mixedOptional = c?.isError || d?.error // expect: no-or-grouped-query-states
export const sameQuery = a.isError || a.error
export const sameOptional = d?.isError || d?.error
export const mutationMixed = a.isError || saveMutation.error
export const optionalMutation = saveMutation?.error || b?.isError
export const loadingMixed = a.isLoading || b.isError
export const sameRead = a.error || a.error // expect: no-or-grouped-query-states
export const threeWay = a.isError || c?.isError || d?.error // expect: no-or-grouped-query-states
export const dataError = e.isError || e.data?.error
export const dataErrorReversed = e.data?.error || e.isError
export const prefixName = a.isError || ab.error // expect: no-or-grouped-query-states
