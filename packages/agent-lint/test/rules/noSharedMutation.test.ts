import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noSharedMutation } from '../../rules/noSharedMutation.ts'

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

ruleTester.run(
  'no-shared-mutation: aliases and keyed collections',
  noSharedMutation,
  {
    valid: [
      // A collection the function made itself.
      "export const build = () => { const seen = new Set<string>(); seen.add('a'); return seen }",
      "export const build = () => { const map = new Map<string, number>(); const alias = map; alias.set('a', 1); return map }",
      // Reads, and a set method on something that is not a built-in collection.
      "export const read = (map: ReadonlyMap<string, number>) => map.get('a')",
      "export const save = (store: { set(key: string): void }) => { store.set('a') }",
      // A Map or Set the enclosing function made, filled by callbacks and
      // local helpers that run inside that call.
      'export type Tree = { readonly name: string; readonly children: ReadonlyArray<Tree> }; export const names = (root: Tree) => { const visited = new Set<string>(); const walk = (node: Tree): void => { if (visited.has(node.name)) return; visited.add(node.name); node.children.forEach(walk) }; walk(root); return visited }',
      'export const unique = (ids: ReadonlyArray<string>) => { const seen = new Set<string>(); return ids.filter((id) => { if (seen.has(id)) return false; seen.add(id); return true }) }',
      'export const byName = (rows: ReadonlyArray<{ name: string; count: number }>) => { const totals = new Map<string, number>(); rows.forEach((row) => { totals.set(row.name, (totals.get(row.name) ?? 0) + row.count) }); return totals }',
      'export const count = (ids: ReadonlyArray<string>) => { const seen = new Set<string>(); function note(id: string) { seen.add(id) } for (const id of ids) note(id); return seen.size }',
      // So may an array, a typed array or an object the enclosing function made.
      'export type Tree = { readonly name: string; readonly children: ReadonlyArray<Tree> }; export const names = (root: Tree) => { const ordered: string[] = []; const visit = (node: Tree): void => { ordered.push(node.name); node.children.forEach(visit) }; visit(root); return ordered }',
      'export const withExtra = (base: ReadonlyArray<string>, extra: ReadonlyArray<string>) => { const list = [...base]; extra.forEach((item) => { list.push(item) }); return list }',
      'export const pixels = (shades: ReadonlyArray<number>) => { const data = new Uint8Array(shades.length); shades.forEach((shade, index) => { data[index] = shade }); return data }',
      'export const slots = (size: number) => { const all = new Array<number>(size); function put(index: number) { all[index] = index } for (let index = 0; index < size; index++) put(index); return all }',
      'export const allOpen = (keys: ReadonlyArray<string>) => { const open: Record<string, boolean> = {}; keys.forEach((key) => { open[key] = true }); return open }',
      "import { ok, type Result } from 'neverthrow'; export const parse = (rows: ReadonlyArray<number>) => { const records: number[] = []; const result = rows.reduce<Result<void, Error>>((step, row) => step.andThen(() => ok(row).map((record) => { records.push(record) })), ok(undefined)); return result.map(() => records) }",
      'export const loadAll = async (ids: ReadonlyArray<string>, load: (id: string) => Promise<number>) => { const results: number[] = []; const runOne = async (index: number) => { results[index] = await load(ids[index] ?? "") }; await Promise.all(ids.map((_, index) => runOne(index))); return results }',
      // An async helper or callback the function awaits.
      'export const load = async (ids: ReadonlyArray<string>, fetchOne: (id: string) => Promise<number>) => { const seen = new Map<string, number>(); const runOne = async (id: string) => { seen.set(id, await fetchOne(id)) }; for (const id of ids) await runOne(id); return seen }',
      'export const load = async (ids: ReadonlyArray<string>, fetchOne: (id: string) => Promise<number>) => { const list: number[] = []; await Promise.all(ids.map(async (id) => { list.push(await fetchOne(id)) })); return list }',
      // Platform objects stay exempt.
      "export const query = (url: URL) => { url.searchParams.set('a', 'b') }",
      "export const header = (headers: Headers) => { headers.delete('a') }",
      // A copy is not an alias.
      'export const append = (values: number[]) => { const list = [...values]; list.push(1); return list }',
      'export const append = (values: number[]) => { let list = values; list = [...list]; list.push(1); return list }',
      // Refs are written through an alias too.
      'export const keep = (ref: { current: number }) => { const alias = ref; alias.current = 1 }',
      // What a ref holds is changed as freely through an alias as through the ref.
      "export const keep = (ref: { current: Set<string> }) => { const held = ref.current; held.add('a') }",
    ],
    invalid: [
      {
        code: "const cache = new Map<string, number>(); export const remember = () => { cache.set('a', 1) }",
        errors: [
          { messageId: 'shared', data: { owner: 'the module-level `cache`' } },
        ],
      },
      {
        code: "export const mark = (seen: Set<string>) => { seen.add('a') }",
        errors: [
          { messageId: 'shared', data: { owner: 'the parameter `seen`' } },
        ],
      },
      {
        code: 'export const forget = (cache: WeakMap<object, number>, key: object) => { cache.delete(key) }',
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'export const reset = (seen: WeakSet<object>, all: Map<string, number>) => { seen.delete({}); all.clear() }',
        errors: [{ messageId: 'shared' }, { messageId: 'shared' }],
      },
      {
        code: "export const mark = (seen?: Set<string>) => { seen?.add('a') }",
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'export class Bus { listeners = new Set<() => void>(); on(listener: () => void) { this.listeners.add(listener) } }',
        errors: [{ messageId: 'shared', data: { owner: '`this`' } }],
      },
      {
        code: 'export const append = (values: number[]) => { const list = values; list.push(1) }',
        errors: [
          {
            messageId: 'shared',
            data: { owner: 'the parameter `values` (through `list`)' },
          },
        ],
      },
      {
        code: 'export const append = (props: { items: number[] }) => { const items = props.items; items.push(1) }',
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'export const append = (props: { items: number[] }) => { const { items } = props; items.push(1) }',
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'export const append = (values: number[]) => { const list = values; const again = list; again.push(1) }',
        errors: [
          {
            messageId: 'shared',
            data: {
              owner: 'the parameter `values` (through `again`, `list`)',
            },
          },
        ],
      },
      {
        code: 'const shared = { count: 0 }; export const bump = () => { const alias = shared; alias.count = 1 }',
        errors: [
          {
            messageId: 'shared',
            data: { owner: 'the module-level `shared` (through `alias`)' },
          },
        ],
      },
      {
        code: 'export class Box { x = 0; bump() { const self = this; self.x = 1 } }',
        errors: [
          { messageId: 'shared', data: { owner: '`this` (through `self`)' } },
        ],
      },
      // A Map or Set that outlives the call that made it.
      {
        code: 'export const memo = () => { const cache = new Map<string, number>(); return (key: string) => { cache.set(key, 1) } }',
        errors: [
          {
            messageId: 'shared',
            data: { owner: '`cache`, captured from an outer function' },
          },
        ],
      },
      {
        code: 'declare function subscribe(listener: (id: string) => void): void; export const track = () => { const seen = new Set<string>(); subscribe((id) => { seen.add(id) }); return seen }',
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'declare function register(listener: (id: string) => void): void; export const track = () => { const seen = new Set<string>(); const note = (id: string) => { seen.add(id) }; register(note); return seen }',
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'export const createRecorder = () => { const seen = new Set<string>(); const note = (key: string) => { seen.add(key) }; return (key: string) => note(key) }',
        errors: [
          {
            messageId: 'shared',
            data: { owner: '`seen`, captured from an outer function' },
          },
        ],
      },
      {
        code: 'export const store = () => { const items = new Map<string, number>(); return { put: (key: string) => { items.set(key, 1) } } }',
        errors: [{ messageId: 'shared' }],
      },
      {
        code: "export const put = (map: Map<string, number>) => { const alias = map; alias.set('a', 1) }",
        errors: [{ messageId: 'shared' }],
      },
      // A ResultAsync runs its steps later, as a promise does.
      {
        code: "import { okAsync } from 'neverthrow'; export const later = () => { const records: number[] = []; okAsync(1).andThen((row) => okAsync(row)).map((row) => { records.push(row) }); return records }",
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'export const later = (pending: Promise<ReadonlyArray<number>>) => { const seen = new Set<number>(); void pending.then((rows) => rows.forEach((row) => { seen.add(row) })); return seen }',
        errors: [{ messageId: 'shared' }],
      },
      // An async helper or callback the function does not await may write after it returned.
      {
        code: "export const load = (ids: ReadonlyArray<string>, fetchOne: (id: string) => Promise<number>) => { const list: number[] = []; const runOne = async (id: string) => { list.push(await fetchOne(id)) }; void runOne('a'); return list }",
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'export const load = (ids: ReadonlyArray<string>, fetchOne: (id: string) => Promise<number>) => { const seen = new Map<string, number>(); const runOne = async (id: string) => { seen.set(id, await fetchOne(id)) }; void Promise.all(ids.map((id) => runOne(id))); return seen }',
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'export const load = (ids: ReadonlyArray<string>, fetchOne: (id: string) => Promise<number>) => { const list: number[] = []; ids.forEach(async (id) => { list.push(await fetchOne(id)) }); return list }',
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'export const load = (ids: ReadonlyArray<string>, fetchOne: (id: string) => Promise<number>) => { const seen = new Map<string, number>(); void Promise.all(ids.map(async (id) => { seen.set(id, await fetchOne(id)) })); return seen }',
        errors: [{ messageId: 'shared' }],
      },
      // Only a built-in or neverthrow's own Result runs a step at once.
      {
        code: "import type { Result, ResultAsync } from 'neverthrow'; export const read = (source: Result<number, Error> | ResultAsync<number, Error>) => { const records: number[] = []; void source.map((record) => { records.push(record) }); return records }",
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'declare const keeper: { andThen(run: (value: number) => void): void }; export const keep = () => { const list: number[] = []; keeper.andThen((value) => { list.push(value) }); return list }',
        errors: [{ messageId: 'shared' }],
      },
      // An array or object that outlives the call that made it.
      {
        code: 'export const store = () => { const entries: Record<string, number> = {}; return { put: (key: string) => { entries[key] = 1 } } }',
        errors: [
          {
            messageId: 'shared',
            data: { owner: '`entries`, captured from an outer function' },
          },
        ],
      },
      {
        code: "export const clicks = (target: EventTarget) => { const times: number[] = []; target.addEventListener('click', () => { times.push(1) }); return times }",
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'export const later = () => { const ticks = new Array<number>(); setTimeout(() => { ticks.push(1) }, 10); return ticks }',
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'export const collect = (pending: Promise<number>) => { const values: number[] = []; void pending.then((value) => { values.push(value) }); return values }',
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'declare function each(items: ReadonlyArray<string>, run: (item: string) => void): void; export const gather = (items: ReadonlyArray<string>) => { const kept: string[] = []; const data = new Uint8Array(1); each(items, (item) => { kept.push(item); data[0] = 1 }); return kept }',
        errors: [{ messageId: 'shared' }, { messageId: 'shared' }],
      },
      {
        code: 'export const fill = (values: number[]) => { [1, 2].forEach((value) => { values.push(value) }) }',
        errors: [
          { messageId: 'shared', data: { owner: 'the parameter `values`' } },
        ],
      },
      {
        code: 'let kept: number[] = []; export const keep = () => { const list = kept; [1].forEach((value) => { list.push(value) }); kept = list }',
        errors: [
          {
            messageId: 'shared',
            data: { owner: '`list`, captured from an outer function' },
          },
        ],
      },
    ],
  },
)

ruleTester.run(
  'no-shared-mutation: a reduce fills its own accumulator, a ref holds a writable object',
  noSharedMutation,
  {
    valid: [
      // A reduce callback fills the value made as the initial value of the same call.
      'export const countAll = (names: ReadonlyArray<string>) => names.reduce((counts, name) => counts.set(name, (counts.get(name) ?? 0) + 1), new Map<string, number>())',
      'export const distinct = (values: ReadonlyArray<number>) => values.reduce((seen, value) => seen.add(value), new Set<number>())',
      'export const reversed = (values: ReadonlyArray<number>) => values.reduceRight<number[]>((list, value) => { list.push(value); return list }, [])',
      'export const byId = (rows: ReadonlyArray<{ id: string }>) => rows.reduce<Record<string, { id: string }>>((index, row) => { index[row.id] = row; return index }, {})',
      'export const tally = (names: ReadonlyArray<string>) => names.reduce<Record<string, number>>((totals, name) => ((totals[name] = (totals[name] ?? 0) + 1), totals), {})',
    ],
    invalid: [
      // A reduce whose initial value the function did not make.
      {
        code: 'export const fill = (names: ReadonlyArray<string>, counts: Map<string, number>) => names.reduce((total, name) => total.set(name, 1), counts)',
        errors: [
          { messageId: 'shared', data: { owner: 'the parameter `total`' } },
        ],
      },
      {
        code: "import { totals } from './totals'; export const count = (names: ReadonlyArray<string>) => names.reduce((counts: Record<string, number>, name) => { counts[name] = 1; return counts }, totals)",
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'const totals = new Map<string, number>(); export const count = (names: ReadonlyArray<string>) => names.reduce((counts, name) => counts.set(name, 1), totals)',
        errors: [{ messageId: 'shared' }],
      },
      // A callback that hands on another value than its accumulator, or writes deeper than it.
      {
        code: 'const shared: number[] = []; export const collect = (values: ReadonlyArray<number>) => values.reduce<number[]>((list, value) => { list.push(value); return shared }, [])',
        errors: [{ messageId: 'shared' }],
      },
      {
        code: 'export const collect = (values: ReadonlyArray<number>, items: number[]) => values.reduce((state, value) => { state.items.push(value); return state }, { items })',
        errors: [{ messageId: 'shared' }],
      },
      // A write through an alias of something that is not a ref's object.
      {
        code: 'export const keep = (props: { state: { count: number } }) => { const held = props.state; held.count = 1 }',
        errors: [
          {
            messageId: 'shared',
            data: { owner: 'the parameter `props` (through `held`)' },
          },
        ],
      },
      // A plain object with a `current` field is not a React ref: a write into what it holds is reported, also through an alias.
      {
        code: 'export const keep = (ref: { current: { count: number } }) => { const held = ref.current; held.count = 1 }',
        errors: [
          {
            messageId: 'shared',
            data: { owner: 'the parameter `ref` (through `held`)' },
          },
        ],
      },
      {
        code: 'export const nextPage = (pagination: { current: { page: number } }) => { pagination.current.page += 1 }',
        errors: [
          {
            messageId: 'shared',
            data: { owner: 'the parameter `pagination`' },
          },
        ],
      },
      {
        code: 'const counter = { current: { count: 0 } }; export const bump = () => { counter.current.count += 1 }',
        errors: [
          {
            messageId: 'shared',
            data: { owner: 'the module-level `counter`' },
          },
        ],
      },
      // A module-level Map written from a function.
      {
        code: 'const inFlight = new Map<number, Promise<void>>(); export const ensure = (id: number, run: () => Promise<void>) => { const pending = run().finally(() => inFlight.delete(id)); inFlight.set(id, pending); return pending }',
        errors: [
          {
            messageId: 'shared',
            data: { owner: 'the module-level `inFlight`' },
          },
          {
            messageId: 'shared',
            data: { owner: 'the module-level `inFlight`' },
          },
        ],
      },
    ],
  },
)

// The shape of React's events: `target` and `currentTarget` are `EventTarget & T`.
const REACT_EVENTS =
  'type ChangeEvent<T> = { target: EventTarget & T; currentTarget: EventTarget & T }; type UIEvent<T> = { target: EventTarget; currentTarget: EventTarget & T };'

ruleTester.run(
  'no-shared-mutation: a DOM element is a browser object',
  noSharedMutation,
  {
    valid: [
      // A write to a property of a DOM element reached through an event.
      `${REACT_EVENTS} export const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => { event.target.value = '' }`,
      `${REACT_EVENTS} export const handleScroll = (event: UIEvent<HTMLDivElement>) => { event.currentTarget.scrollTop = 0 }`,
      `${REACT_EVENTS} export const clear = (event: ChangeEvent<HTMLInputElement>) => { const input = event.target; input.value = '' }`,
      'export const reset = (event: Event & { currentTarget: HTMLFormElement }) => { event.currentTarget.title = "idle" }',
      // A parameter typed as a DOM element is a browser object, whoever made it.
      "export const clear = (input: HTMLInputElement) => { input.value = '' }",
      "export const clearEither = (field: HTMLInputElement | HTMLTextAreaElement) => { field.value = '' }",
    ],
    invalid: [
      // A plain object with a field named `target` is not a DOM element.
      {
        code: "export const clear = (event: { target: { value: string } }) => { event.target.value = '' }",
        errors: [
          { messageId: 'shared', data: { owner: 'the parameter `event`' } },
        ],
      },
      // A type the rule cannot read is reported.
      {
        code: "export const clear = (event: { target: any }) => { event.target.value = '' }",
        errors: [{ messageId: 'shared' }],
      },
      // A union with a plain object is not wholly a browser object.
      {
        code: "export const clear = (field: HTMLInputElement | { value: string }) => { field.value = '' }",
        errors: [{ messageId: 'shared' }],
      },
      {
        code: "export const clear = (event: { target: EventTarget & { value: string } }) => { event.target.value = '' }",
        errors: [{ messageId: 'shared' }],
      },
      // A URL or an options object the DOM library declares is a value, not an event target.
      {
        code: "export const clearHash = (options: { url: URL }) => { options.url.hash = '' }",
        errors: [{ messageId: 'shared' }],
      },
      {
        code: "export const post = (options: { init: RequestInit }) => { options.init.method = 'POST' }",
        errors: [{ messageId: 'shared' }],
      },
      {
        code: "export const margin = (options: { observer: IntersectionObserverInit }) => { options.observer.rootMargin = '0px' }",
        errors: [{ messageId: 'shared' }],
      },
    ],
  },
)
