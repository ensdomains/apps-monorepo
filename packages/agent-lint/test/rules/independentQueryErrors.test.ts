import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { independentQueryErrors } from '../../rules/independentQueryErrors.ts'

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

/**
 * TanStack's results as the package declares them. The fixtures cannot import
 * the package, so each case is a script that declares the module itself.
 */
const queryCore = `
declare module '@tanstack/query-core' {
  interface QueryObserverBaseResult<TData> { data: TData | undefined; error: Error | null; isError: boolean; isPending: boolean }
  export interface QueryObserverSuccessResult<TData> extends QueryObserverBaseResult<TData> { data: TData; error: null; isError: false }
  export interface QueryObserverLoadingErrorResult<TData> extends QueryObserverBaseResult<TData> { data: undefined; error: Error; isError: true }
  export type QueryObserverResult<TData> = QueryObserverSuccessResult<TData> | QueryObserverLoadingErrorResult<TData>
  export interface MutationObserverBaseResult { error: Error | null; isError: boolean }
}
type QueryResult<TData> = import('@tanstack/query-core').QueryObserverResult<TData>
type SuspenseResult<TData> = Omit<QueryResult<TData>, 'isPending'>
type MutationResult = import('@tanstack/query-core').MutationObserverBaseResult
declare const useNames: () => QueryResult<ReadonlyArray<string>>
declare const useGrace: () => QueryResult<number>
declare const useRecords: () => SuspenseResult<string>
declare const useSave: () => MutationResult
declare const useForm: () => { isError: boolean; error: string | null }
`

const grouped = [{ messageId: 'grouped' as const }]

ruleTester.run('independent-query-errors', independentQueryErrors, {
  valid: [
    // Each query's error on its own.
    `${queryCore} const { isError: isNamesError } = useNames(); const { isError: isGraceError } = useGrace(); const a = isNamesError ? 1 : isGraceError ? 2 : 0`,
    // Two states of one query.
    `${queryCore} const { isError, error } = useNames(); const b = isError || error !== null`,
    `${queryCore} const names = useNames(); const { isError } = names; const c = isError || names.error`,
    // Two plain reads: plugin/no-or-grouped-query-states reports those.
    `${queryCore} const names = useNames(); const grace = useGrace(); const d = names.isError || grace.isError`,
    // A mutation's error, or a form's, is not a query's.
    `${queryCore} const { isError: isNamesError } = useNames(); const { isError: isSaveError } = useSave(); const e = isNamesError || isSaveError`,
    `${queryCore} const { error: nameError } = useForm(); const { error: urlError } = useForm(); const f = nameError || urlError`,
    // A name that may be reassigned is not a copy of the state.
    `${queryCore} let isNamesError = useNames().isError; const { isError: isGraceError } = useGrace(); isNamesError = false; const g = isNamesError || isGraceError`,
    // Loading is not an error state.
    `${queryCore} const { isPending: isNamesPending } = useNames(); const { isPending: isGracePending } = useGrace(); const h = isNamesPending || isGracePending`,
  ],
  invalid: [
    {
      code: `${queryCore} const { isError: isNamesError } = useNames(); const { isError: isGraceError } = useGrace(); const a = isNamesError || isGraceError`,
      errors: grouped,
    },
    {
      code: `${queryCore} const { error: namesError } = useNames(); const { error: graceError } = useGrace(); const b = namesError || graceError`,
      errors: grouped,
    },
    {
      // Mixed states, a copied name and a plain read, an optional query.
      code: `${queryCore} const records: SuspenseResult<string> | undefined = useRecords(); const { isError: isNamesError } = useNames(); const c = isNamesError || records?.error`,
      errors: grouped,
    },
    {
      // Copied by reading the property, inside a longer chain.
      code: `${queryCore} const names = useNames(); const grace = useGrace(); const namesFailed = names.isError; const d = namesFailed || Math.random() > 1 || grace.error`,
      errors: grouped,
    },
    {
      // Grouped, then gated: the || itself reports, once.
      code: `${queryCore} const { isError: isNamesError } = useNames(); const { isError: isGraceError = false } = useGrace(); const hasNames = true; const e = ((isNamesError || isGraceError) && hasNames) || false`,
      errors: grouped,
    },
    {
      code: `${queryCore} const Banner = () => { const { isError: isNamesError } = useNames(); const { isError: isGraceError } = useGrace(); return (isNamesError || isGraceError) ? <p>failed</p> : null }`,
      filename: 'react.tsx',
      errors: grouped,
    },
  ],
})
