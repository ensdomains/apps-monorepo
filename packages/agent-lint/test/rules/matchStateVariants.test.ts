import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { matchStateVariants } from '../../rules/matchStateVariants.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      projectService: true,
      tsconfigRootDir: join(import.meta.dirname, '../rule-fixtures'),
    },
  },
})

const values = `
type Status = 'loading' | 'error' | 'success'
declare const status: Status
declare const maybeStatus: Status | undefined
declare const toggle: 'on' | 'off'
declare const open: 'a' | 'b' | (string & {})
declare const name: string
declare const value: unknown
declare const isReady: boolean
declare const event:
  | { readonly type: 'start'; readonly at: number }
  | { readonly type: 'stop' }
  | { readonly type: 'pause' }
declare const save: () => void
declare const direction: 'asc' | 'desc'
declare const phase: 'idle' | 'running'
declare const job: { readonly status: 'queued' | 'done' }
`

const at = (code: string) => ({
  code: `${values}${code}`,
  filename: 'react.tsx',
})

ruleTester.run('match-state-variants', matchStateVariants, {
  valid: [
    // A union of two variants reads as a boolean.
    at("export const a = toggle === 'on' ? 1 : 2"),
    // A number is a quantity, alone or beside the variants.
    at(
      "declare const years: 1 | 2 | 3 | 5; export const p = years === 1 ? 'year' : 'years'",
    ),
    at(
      "declare const size: 'small' | 'medium' | 'large' | 0; export const q = size === 0 ? 1 : 2",
    ),
    // No closed set of literals.
    at("export const b = name === 'root' ? 1 : 2"),
    at("export const c = open === 'a' ? 1 : 2"),
    at('export const d = isReady ? 1 : 2'),
    // typeof names no state of the code's.
    at("export const e = typeof value === 'string' ? 1 : 2"),
    // Two values of the state compared with each other test no single variant.
    at(
      'declare const other: Status; export const f = status === other ? 1 : 2',
    ),
    // Narrowed to two variants by the early return, under a name that is no state's.
    at(
      "declare const size: 'small' | 'medium' | 'large'; export const g = () => { if (size === 'small') return 0; return size === 'medium' ? 1 : 2 }",
    ),
    // Two variants under a name that is no state's.
    at("export const t1 = direction === 'asc' ? 1 : -1"),
    at(
      "declare const mode: 'light' | 'dark'; export const t2 = <div>{mode === 'dark' && <span />}</div>",
    ),
    // A two-variant `type` field is not taken for a state: DOM and library props use the name.
    at(
      "declare const field: { readonly type: 'text' | 'email' }; export const t3 = field.type === 'email' ? 1 : 2",
    ),
    // == is left to the reader.
    at("export const t4 = phase == 'idle' ? 1 : 2"),
    // A library's pair cannot grow under the code.
    at(
      "declare const settled: PromiseSettledResult<number>; export const t5 = settled.status === 'fulfilled' ? settled.value : 0",
    ),
    at(
      "declare const results: ReadonlyArray<PromiseSettledResult<number>>; export const t6 = results.map(({ status }) => status === 'fulfilled' ? 1 : 0)",
    ),
    // A string narrowed to two literals declares no state.
    at(
      "declare const connection: { readonly status: string }; export const t11 = () => { const { status } = connection; if (status !== 'connected' && status !== 'idle') return 0; return status === 'connected' ? 1 : 2 }",
    ),
    // At two variants only a ternary: a lone && renders or adds one variant's part.
    at("export const t12 = <div>{job.status === 'done' && <span />}</div>"),
    at(
      "export const t13 = { ...(job.status === 'done' && { finished: true }) }",
    ),
    // A JSX child that renders one variant or nothing is the same code as a lone &&.
    at("export const t20 = <div>{phase === 'running' ? <span /> : null}</div>"),
    at("export const t21 = <>{phase === 'running' ? undefined : <span />}</>"),
    at("export const t22 = <div>{job.status === 'done' ? <b /> : false}</div>"),
    // A suffix in a template literal, a class name in cn.
    at(`export const t14 = \`\${phase === 'running' ? '…' : ''}\``),
    at(
      "declare const cn: (...names: ReadonlyArray<string>) => string; export const t15 = cn('p-2', phase === 'running' ? 'opacity-50' : '')",
    ),
    // A library's pair read into a variable or a parameter of our own.
    at(
      "declare const settled: PromiseSettledResult<number>; export const t16 = () => { const status = settled.status; return status === 'fulfilled' ? 1 : 0 }",
    ),
    at(
      "export const t17 = (status: PromiseSettledResult<number>['status']) => status === 'fulfilled' ? 1 : 0",
    ),
    at(
      "type SettledStatus = PromiseSettledResult<number>['status']; export const t18 = (status: SettledStatus) => status === 'fulfilled' ? 1 : 0",
    ),
    at(
      "export const t19 = (status: Exclude<PromiseSettledResult<number>['status'], 'x'>) => status === 'fulfilled' ? 1 : 0",
    ),
    // A plain value inline in a JSX attribute: a class name or a prop.
    at(
      "export const t7 = <div className={phase === 'running' ? 'opacity-50' : ''} />",
    ),
    at(
      "declare const cn: (...names: ReadonlyArray<string | false>) => string; export const t8 = <div className={cn('p-2', job.status === 'done' && 'line-through')} />",
    ),
    // A generic constraint that is no closed union.
    at(
      "export const t9 = <S extends string>(value: S) => value === 'a' ? 1 : 2",
    ),
    at("export const t10 = <S,>(value: S) => value === 'a' ? 1 : 2"),
    // A && that decides a test is a condition, not a branch.
    at(
      "export const h = () => { if (status === 'error' && name) return 1; return 2 }",
    ),
    at("export const i = (status === 'error' && name) ? 1 : 2"),
    at("export const j = !(status === 'error' && name)"),
    // A && whose right side is a boolean is a conjunction.
    at("export const k = status === 'error' && isReady"),
    at("export const l = <input disabled={status === 'loading' && isReady} />"),
    // A nested ternary is noNestedTernary's, outer and inner alike.
    at(
      "export const m = status === 'loading' ? 0 : status === 'error' ? 1 : 2",
    ),
    at(
      "export const n = status === 'loading' ? (event.type === 'start' ? 1 : 2) : 3",
    ),
    // A branch that yields cannot be a match's callback.
    at(
      "declare const step: () => Generator<number, number>; export function* p() { return status === 'error' ? yield* step() : 0 }",
    ),
    at(
      "declare const step: () => Generator<number, number>; export function* q() { status === 'error' && (yield* step()) }",
    ),
    // Three && renders on one value are plugin/match-long-branches'.
    at(`export const o = (
      <div>
        {status === 'loading' && <span />}
        {status === 'error' && <b />}
        {status === 'success' && <i />}
      </div>
    )`),
  ],
  invalid: [
    {
      ...at("export const a = status === 'loading' ? <span /> : <div />"),
      errors: [
        {
          messageId: 'variant',
          data: { text: "status === 'loading'", count: '3', subject: 'status' },
        },
      ],
    },
    {
      // A render with one && on one variant.
      ...at("export const b = <div>{status === 'error' && <span />}</div>"),
      errors: [{ messageId: 'variant' }],
    },
    {
      // Outside JSX, and with !==.
      ...at("export const c = status !== 'success' ? 'Waiting' : 'Done'"),
      errors: [{ messageId: 'variant' }],
    },
    {
      // undefined is no variant of the state, and the literal may come first.
      ...at("export const d = 'error' === maybeStatus ? 1 : 2"),
      errors: [
        {
          messageId: 'variant',
          data: {
            text: "'error' === maybeStatus",
            count: '3',
            subject: 'maybeStatus',
          },
        },
      ],
    },
    {
      // A discriminating property.
      ...at("export const e = event.type === 'start' ? event.at : undefined"),
      errors: [
        {
          messageId: 'variant',
          data: {
            text: "event.type === 'start'",
            count: '3',
            subject: 'event.type',
          },
        },
      ],
    },
    {
      ...at(`enum Kind { Root, Branch, Leaf }
      declare const kind: Kind
      export const f = kind === Kind.Root ? 'root' : 'other'`),
      errors: [
        {
          messageId: 'variant',
          data: { text: 'kind === Kind.Root', count: '3', subject: 'kind' },
        },
      ],
    },
    {
      // The enum member may come first.
      ...at(`enum Kind { Root, Branch, Leaf }
      declare const kind: Kind
      export const f = Kind.Root === kind ? 'root' : 'other'`),
      errors: [
        {
          messageId: 'variant',
          data: { text: 'Kind.Root === kind', count: '3', subject: 'kind' },
        },
      ],
    },
    {
      ...at(`enum Kind { A = 'a', B = 'b', C = 'c' }
      declare const kind: Kind
      export const f = Kind.A === kind ? 1 : 2`),
      errors: [
        {
          messageId: 'variant',
          data: { text: 'Kind.A === kind', count: '3', subject: 'kind' },
        },
      ],
    },
    {
      // A && that gives a value or runs a call is a branch.
      ...at("export const g = status === 'error' && 'Failed'"),
      errors: [{ messageId: 'variant' }],
    },
    {
      ...at("export const h = () => { status === 'success' && save() }"),
      errors: [{ messageId: 'variant' }],
    },
    {
      // Two && renders on one value are not yet three branches.
      ...at(`export const i = (
        <div>
          {status === 'loading' && <span />}
          {status === 'error' && <b />}
        </div>
      )`),
      errors: [{ messageId: 'variant' }, { messageId: 'variant' }],
    },
    {
      // Numbers among the members are left out; three variants remain.
      ...at(
        "declare const size: 'small' | 'medium' | 'large' | 0; export const l = size === 'small' ? 1 : 2",
      ),
      errors: [
        {
          messageId: 'variant',
          data: { text: "size === 'small'", count: '3', subject: 'size' },
        },
      ],
    },
    {
      ...at(
        "declare const width: 'auto' | 'full' | 'fit' | number; export const m = width === 'auto' ? 1 : 2",
      ),
      errors: [
        {
          messageId: 'variant',
          data: { text: "width === 'auto'", count: '3', subject: 'width' },
        },
      ],
    },
    {
      // A yield inside a function in a branch is that function's.
      ...at(
        "declare const step: () => Generator<number, number>; export const k = status === 'error' ? function* () { yield* step() } : undefined",
      ),
      errors: [{ messageId: 'variant' }],
    },
    {
      // Two variants named as a state: a variable, a property, an && render.
      ...at("export const n1 = phase === 'running' ? 'Stop' : 'Start'"),
      errors: [
        {
          messageId: 'pair',
          data: { text: "phase === 'running'", count: '2', subject: 'phase' },
        },
      ],
    },
    {
      // Narrowed to two variants by the early return, still a state.
      ...at(
        "export const n3 = () => { if (status === 'loading') return 0; return status === 'error' ? 1 : 2 }",
      ),
      errors: [
        {
          messageId: 'pair',
          data: { text: "status === 'error'", count: '2', subject: 'status' },
        },
      ],
    },
    {
      // The union's type name says it is a state, whatever the value is called.
      ...at(
        "type UploadState = 'idle' | 'sending'; declare const upload: UploadState; export const n4 = upload === 'idle' ? 1 : 2",
      ),
      errors: [{ messageId: 'pair' }],
    },
    {
      ...at(`enum ImageKind { Avatar, Header }
      declare const image: ImageKind
      export const n5 = image === ImageKind.Avatar ? 'round' : 'wide'`),
      errors: [{ messageId: 'pair' }],
    },
    {
      // A tagged error and a destructured state.
      ...at(
        "declare const failure: { readonly _tag: 'Timeout' } | { readonly _tag: 'Refused' }; export const n6 = failure._tag === 'Timeout' ? 1 : 2",
      ),
      errors: [{ messageId: 'pair' }],
    },
    {
      ...at(
        "export const n7 = ({ status }: { readonly status: 'open' | 'closed' }) => status === 'open' ? 1 : 2",
      ),
      errors: [{ messageId: 'pair' }],
    },
    {
      // A null branch elsewhere: an argument, a returned value, an attribute's value, an initialiser.
      ...at(
        "declare const use: (file: string | null) => void; export const n15 = () => use(phase === 'running' ? 'x' : null)",
      ),
      errors: [{ messageId: 'pair' }],
    },
    {
      ...at("export const n16 = () => phase === 'running' ? <span /> : null"),
      errors: [{ messageId: 'pair' }],
    },
    {
      ...at(
        "export const n17 = <div title='x' children={phase === 'running' ? <span /> : null} />",
      ),
      errors: [{ messageId: 'pair' }],
    },
    {
      ...at("export const n18 = phase === 'running' ? <span /> : null"),
      errors: [{ messageId: 'pair' }],
    },
    {
      // A JSX child with two renders.
      ...at(
        "export const n19 = <div>{phase === 'running' ? <span /> : <b />}</div>",
      ),
      errors: [{ messageId: 'pair' }],
    },
    {
      // Three variants are reported as JSX children with a null branch too.
      ...at(
        "export const n20 = <div>{status === 'error' ? <span /> : null}</div>",
      ),
      errors: [{ messageId: 'variant' }],
    },
    {
      // TypeScript's own helpers keep a pair of the code's own.
      ...at(
        "export const n14 = (status: Exclude<Status, 'success'>) => status === 'error' ? 1 : 2",
      ),
      errors: [{ messageId: 'pair' }],
    },
    {
      // In a JSX attribute, branches that render are no plain value.
      ...at(
        "export const n8 = <div title='x' children={phase === 'running' ? <span /> : <b />} />",
      ),
      errors: [{ messageId: 'pair' }],
    },
    {
      // A plain value in a JSX attribute is still reported at three variants.
      ...at(
        "export const n9 = <div className={status === 'error' ? 'text-red' : ''} />",
      ),
      errors: [{ messageId: 'variant' }],
    },
    {
      // A function in an attribute is code, not an attribute's value.
      ...at(
        "export const n10 = <button onClick={() => (phase === 'idle' ? save() : undefined)} />",
      ),
      errors: [{ messageId: 'pair' }],
    },
    {
      // A value typed by a generic: the variants of its constraint, once.
      ...at(
        "export const n11 = <S extends 'a' | 'b' | 'c'>(value: S) => value === 'a' ? 1 : 2",
      ),
      errors: [
        {
          messageId: 'variant',
          data: { text: "value === 'a'", count: '3', subject: 'value' },
        },
      ],
    },
    {
      ...at(
        "export const n12 = <S extends Status>(status: S) => status === 'error' ? 1 : 2",
      ),
      errors: [{ messageId: 'variant' }],
    },
    {
      ...at(
        "export const n13 = <K extends 'draft' | 'final'>(kind: K) => kind === 'draft' ? 1 : 2",
      ),
      errors: [{ messageId: 'pair' }],
    },
    {
      // A ternary in another's test is no nested ternary to Biome.
      ...at("export const j = (status === 'error' ? isReady : false) ? 1 : 2"),
      errors: [{ messageId: 'variant' }],
    },
  ],
})
