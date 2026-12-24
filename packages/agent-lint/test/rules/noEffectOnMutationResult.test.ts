import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noEffectOnMutationResult } from '../../rules/noEffectOnMutationResult.ts'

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
 * TanStack's results as query-core declares them. The fixtures cannot import
 * the package, so each case is a script that declares the module itself.
 */
const queryCore = `
declare module '@tanstack/query-core' {
  interface MutationObserverBaseResult<TData> { data: TData | undefined; error: Error | null; isError: boolean; isSuccess: boolean; isPending: boolean; status: string; reset: () => void }
  export interface MutationObserverIdleResult<TData> extends MutationObserverBaseResult<TData> { data: undefined; error: null; isError: false; isSuccess: false }
  export interface MutationObserverSuccessResult<TData> extends MutationObserverBaseResult<TData> { data: TData; error: null; isError: false; isSuccess: true }
  export type MutationObserverResult<TData> = MutationObserverIdleResult<TData> | MutationObserverSuccessResult<TData>
  export interface QueryObserverBaseResult<TData> { data: TData | undefined; error: Error | null; isError: boolean; isSuccess: boolean }
}
type MutationResult = import('@tanstack/query-core').MutationObserverResult<number> & { mutate: () => void }
declare const useEffect: (effect: () => void, dependencies?: ReadonlyArray<unknown>) => void
declare const useLayoutEffect: typeof useEffect
declare const React: { useEffect: typeof useEffect }
declare const useMutation: (options: object) => MutationResult
declare const useSaveProfileMutation: () => MutationResult
declare const useProfile: () => import('@tanstack/query-core').QueryObserverBaseResult<string>
declare const useForm: () => { isSuccess: boolean; data: string; error: string | null }
declare const toast: (text: string) => void
interface RefObject<T> { current: T }
declare const useRef: <T>(initial: T) => RefObject<T>
declare const useState: <T>(initial: T) => readonly [T, (next: T) => void]
declare const queryClient: { invalidateQueries: (filters: object) => Promise<void> }
declare const focusFirst: (node: HTMLElement | null) => void
`

const effect = [{ messageId: 'effect' as const }]

ruleTester.run('no-effect-on-mutation-result', noEffectOnMutationResult, {
  valid: [
    // The plugin's: a mutation that useMutation( made, read by its name or a destructured flag.
    `${queryCore} const local = useMutation({}); useEffect(() => { if (local.isSuccess) toast('saved') }, [local.isSuccess])`,
    `${queryCore} const { isError } = useMutation({}); useEffect(() => { if (isError) toast('failed') }, [isError])`,
    `${queryCore} const local = useMutation({}); const save = useSaveProfileMutation(); useEffect(() => { if (local.isSuccess || save.isSuccess) toast('saved') }, [local.isSuccess, save.isSuccess])`,
    // Other fields of a mutation.
    `${queryCore} const save = useSaveProfileMutation(); useEffect(() => { if (save.isPending) toast(save.status) }, [save.isPending, save.status])`,
    `${queryCore} const save = useSaveProfileMutation(); useEffect(() => save.reset, [save.reset])`,
    // The state read outside an effect.
    `${queryCore} const save = useSaveProfileMutation(); const saved = save.isSuccess ? save.data : 0`,
    // A query's or a form's state.
    `${queryCore} const profile = useProfile(); useEffect(() => { if (profile.data) toast(profile.data) }, [profile.data])`,
    `${queryCore} const { data, error } = useForm(); useEffect(() => { if (error) toast(data) }, [data, error])`,
    // A parameter of the same name inside the effect is not the mutation's.
    `${queryCore} const { mutate } = useSaveProfileMutation(); useEffect(() => { void Promise.resolve(1).then((data) => toast(String(data))); mutate() }, [mutate])`,
    // Work on the committed page through a ref, which onSuccess and onError run before.
    // A child focusing its own error alert, the mutation passed in.
    {
      code: `${queryCore} const SaveError = ({ mutation }: { readonly mutation: MutationResult }) => { const alertRef = useRef<HTMLParagraphElement | null>(null); useEffect(() => { if (mutation.error !== null) alertRef.current?.focus() }, [mutation.error]); return null }`,
      filename: 'react.tsx',
    },
    // The error alert beside our own hook, in a layout effect.
    `${queryCore} const save = useSaveProfileMutation(); const alertRef = useRef<HTMLParagraphElement | null>(null); useLayoutEffect(() => { if (save.isError) alertRef.current?.focus({ preventScroll: true }) }, [save.isError])`,
    // A saved row scrolled into view once the list shows it, also through a name for the node and a frame.
    `${queryCore} const save = useSaveProfileMutation(); const profile = useProfile(); const rowRef = useRef<HTMLLIElement | null>(null); useEffect(() => { if (save.data !== undefined && String(profile.data) === String(save.data)) rowRef.current?.scrollIntoView({ block: 'nearest' }) }, [save.data, profile.data])`,
    `${queryCore} const save = useSaveProfileMutation(); const rowRef = useRef<HTMLLIElement | null>(null); useEffect(() => { const row = rowRef.current; if (save.isSuccess && row !== null) { const frame = requestAnimationFrame(() => row.scrollIntoView()); return () => cancelAnimationFrame(frame) } return undefined }, [save.isSuccess])`,
    // A condition that only reads, beside focus.
    `${queryCore} const save = useSaveProfileMutation(); const alertRef = useRef<HTMLParagraphElement | null>(null); useEffect(() => { if (String(save.data).includes('1')) alertRef.current?.focus() }, [save.data])`,
    // The mutation's own result cleared when the edited name changes: no onSuccess could hold it.
    `${queryCore} const Editor = ({ name }: { readonly name: string }) => { const save = useSaveProfileMutation(); const { reset } = save; useEffect(() => { if (save.data !== undefined) reset() }, [name]); return null }`,
  ],
  invalid: [
    {
      code: `${queryCore} const save = useSaveProfileMutation(); useEffect(() => { if (save.isSuccess) toast('saved') }, [save.isSuccess])`,
      errors: effect,
    },
    {
      // Destructured, also under another name.
      code: `${queryCore} const { error } = useSaveProfileMutation(); useEffect(() => { if (error) toast(error.message) }, [error])`,
      errors: effect,
    },
    {
      code: `${queryCore} const { data: saved } = useSaveProfileMutation(); useLayoutEffect(() => { toast(String(saved)) }, [saved])`,
      errors: effect,
    },
    {
      // Only in the dependency list, on React's namespace, through an optional chain.
      code: `${queryCore} const save: MutationResult | undefined = useSaveProfileMutation(); React.useEffect(() => toast('changed'), [save?.data])`,
      errors: effect,
    },
    {
      // A data or error that useMutation( made, which the plugin does not follow.
      code: `${queryCore} const { data } = useMutation({}); useEffect(() => { if (data !== undefined) toast(String(data)) }, [data])`,
      errors: effect,
    },
    {
      // A mutation passed in.
      code: `${queryCore} const Dialog = ({ mutation }: { readonly mutation: MutationResult }) => { useEffect(() => { if (mutation.isError) toast('failed') }, [mutation.isError]); return null }`,
      filename: 'react.tsx',
      errors: effect,
    },
    // Focus beside a consequence that belongs in the callbacks: state, a toast,
    // a prop, an invalidation, a mutate, a write outside the ref.
    ...[
      'setSaved(true)',
      "toast('failed')",
      'onClose()',
      'void queryClient.invalidateQueries({})',
      'save.mutate()',
      "document.title = 'Saved'",
    ].map((consequence) => ({
      code: `${queryCore} const Dialog = ({ onClose }: { readonly onClose: () => void }) => { const save = useSaveProfileMutation(); const [, setSaved] = useState(false); const alertRef = useRef<HTMLParagraphElement | null>(null); useEffect(() => { if (save.isError) { alertRef.current?.focus(); ${consequence} } }, [save.isError, onClose]); return null }`,
      filename: 'react.tsx',
      errors: effect,
    })),
    ...[
      // A module helper handed the node: what it does is not known.
      'focusFirst(alertRef.current)',
      // Calls on the element that are consequences, not a move of focus.
      'alertRef.current?.click()',
      'formRef.current?.requestSubmit()',
      // A store held in a ref.
      'storeRef.current.setPendingHash(String(save.data))',
    ].map((consequence) => ({
      code: `${queryCore} const save = useSaveProfileMutation(); const alertRef = useRef<HTMLParagraphElement | null>(null); const formRef = useRef<HTMLFormElement | null>(null); const storeRef = useRef({ setPendingHash: (hash: string) => toast(hash) }); useEffect(() => { if (save.isSuccess) ${consequence} }, [save.isSuccess])`,
      errors: effect,
    })),
    {
      // Reset beside a consequence.
      code: `${queryCore} const save = useSaveProfileMutation(); useEffect(() => { if (save.isSuccess) { save.reset(); toast('saved') } }, [save.isSuccess])`,
      errors: effect,
    },
  ],
})
