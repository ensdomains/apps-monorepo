import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { hoistPureHelpers } from '../../rules/hoistPureHelpers.ts'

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

const component = (owner: string) => ({
  messageId: 'hoistValue' as const,
  data: { owner },
})

const helper = (owner: string) => ({
  messageId: 'hoist' as const,
  data: { owner },
})

ruleTester.run(
  'hoist-pure-helpers: constants and config objects',
  hoistPureHelpers,
  {
    valid: [
      // Reads a prop.
      'export const Card = (p: { readonly name: string }) => { const labels = { title: p.name }; return labels }',
      // Reads a hook result.
      'declare const useCount: () => number; export const Card = () => { const count = useCount(); const steps = [count, count + 1]; return steps }',
      // An accumulator filled during the render.
      'type Tab = { readonly key: string }; declare const enabled: boolean; export const Drawer = () => { const tabs: Tab[] = []; if (enabled) { tabs.push({ key: "a" }) } return tabs }',
      // Written to through a property.
      'export const Card = () => { const state = { open: false }; state.open = true; return state }',
      'export const Card = () => { const counts = { a: 0 }; counts.a++; return counts }',
      'export const Card = () => { const counts: Record<string, number> = { a: 0 }; delete counts.a; return counts }',
      'export const Card = () => { const nested = { inner: [1] }; nested.inner.push(2); return nested }',
      'export const Card = () => { const target = {}; Object.assign(target, { a: 1 }); return target }',
      'export const Card = () => { const seen = new Set<string>(); const list = [seen]; return list }',
      // A primitive literal stays with the reviewer.
      'export const Card = () => { const size = 2; const label = "x"; return size + label.length }',
      // A `let`, a destructured name, a value in a callback, a plain function.
      'export const Card = () => { let options = { a: 1 }; options = { a: 2 }; return options }',
      'export const Card = () => { const [first] = [1, 2]; return first }',
      'export const Card = (p: { readonly ids: ReadonlyArray<number> }) => p.ids.map((id) => { const pair = [1, 2]; return pair[0] + id })',
      'export const helper = () => { const options = { a: 1 }; return options }',
      // A local type parameter of a generic component.
      'export const List = <T,>() => { const empty = [] as ReadonlyArray<T>; return empty }',
      // Inside a function the component declares.
      'export const Card = (p: { readonly key: string }) => { const read = () => { const keys = ["a", "b"]; return keys.includes(p.key) }; return read() }',
      // Built by a call, a `new`, or from a value that may change: hoisting
      // would fix it once, at module load.
      'export const Card = () => { const range = { from: new Date(), until: Date.now() + 1000 }; return range }',
      'export const Card = () => { const size = { width: window.innerWidth }; return size }',
      'const format = (value: number) => value.toFixed(2); export const Card = () => { const labels = [format(1), format(2)]; return labels }',
      'declare const tag: (parts: TemplateStringsArray) => string; export const Card = () => { const parts = [tag`a`]; return parts }',
      'let mode = "light"; export const setMode = (next: string) => { mode = next }; export const Card = () => { const theme = { mode }; return theme }',
      'export const useData = async () => { const pending = { data: await Promise.resolve(1) }; return pending }',
    ],
    invalid: [
      {
        code: 'export const Card = () => { const options = { maximumFractionDigits: 2 }; return (1).toLocaleString(undefined, options) }',
        errors: [component('this component')],
      },
      {
        code: 'export const Card = () => { const columns = ["name", "expiry"] as const; return columns.map((column) => column.length) }',
        errors: [component('this component')],
      },
      {
        code: 'const LIMIT = 3; export const useSteps = () => { const steps = [LIMIT, LIMIT * 2]; return steps }',
        errors: [component('this hook')],
      },
      {
        code: 'export function Card() { const empty = {}; const items = [{ label: "a", onPick: (value: string) => value.trim() }]; return [empty, items] }',
        errors: [component('this component'), component('this component')],
      },
      {
        code: 'const Icon = () => null; export const Card = () => { const config = { icon: <Icon />, sizes: [1, 2] }; return config }',
        filename: 'react.tsx',
        errors: [component('this component')],
      },
      // A held function runs later, so its calls and global reads do not
      // count; `undefined` never changes.
      {
        code: 'export const Card = () => { const actions = { stamp: () => Date.now(), empty: undefined }; return actions }',
        errors: [component('this component')],
      },
    ],
  },
)

ruleTester.run(
  'hoist-pure-helpers: components in memo and forwardRef',
  hoistPureHelpers,
  {
    valid: [
      'declare const memo: <T,>(component: T) => T; export const Row = memo((p: { readonly name: string }) => { const greet = () => p.name; return greet() })',
      'declare const memo: <T,>(component: T) => T; export const row = memo(() => { const format = (text: string) => text.trim(); return format("a") })',
      'declare const wrap: <T,>(component: T) => T; export const Row = wrap(() => { const format = (text: string) => text.trim(); return format("a") })',
    ],
    invalid: [
      {
        code: 'declare const memo: <T,>(component: T) => T; export const Row = memo((p: { readonly name: string }) => { const format = (text: string) => text.trim(); return format(p.name) })',
        errors: [helper('this component')],
      },
      {
        code: 'declare const R: { memo: <T,>(component: T) => T }; export const Row = R.memo((p: { readonly name: string }) => { const format = (text: string) => text.trim(); return format(p.name) })',
        errors: [helper('this component')],
      },
      {
        code: 'declare const forwardRef: <T,>(component: T) => T; export const Field = forwardRef(function Field(p: { readonly name: string }) { const format = (text: string) => text.trim(); return format(p.name) })',
        errors: [helper('this component')],
      },
      {
        code: 'declare const React: { memo: <T,>(component: T) => T; forwardRef: <T,>(component: T) => T }; export const Row = React.memo(React.forwardRef((p: { readonly name: string }) => { const sizes = [1, 2]; return sizes.length + p.name.length }))',
        errors: [component('this component')],
      },
      {
        code: 'declare const memo: <T,>(component: T) => T; declare const forwardRef: <T,>(component: T) => T; export const Row = memo(forwardRef(() => { const format = (text: string) => text.trim(); return format("a") }))',
        errors: [helper('this component')],
      },
    ],
  },
)
