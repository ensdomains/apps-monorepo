export interface Profile {
  readonly name: string
  age: number // expect: readonly-members
}
export type Settings = {
  readonly theme: string
  locale: string // expect: readonly-members
}
export type Wrapped = Readonly<{ signal?: AbortSignal }>
export type Picked = Pick<{ id: string; name: string }, 'id'>
declare global {
  interface Window {
    __probe__?: string
  }
}
export const total = (values: number[]) => values.length // expect: readonly-members
export const first = (values: Array<string>) => values.length // expect: readonly-members
export const sum = (values: readonly number[]) => values.length
export const names = (values: ReadonlyArray<string>) => values.length

// Array parameters inside a union: flagged.
export const count = (items: string[] | undefined) => items?.length ?? 0 // expect: readonly-members
export const pick = (ids: Array<string> | null) => ids // expect: readonly-members
export const fine = (ids: readonly string[] | undefined) => ids

// Annotated return types are left alone: a library's signature can fix where the array goes.
export function letters(): string[] {
  return ['a']
}
export const maybe = (): number[] | undefined => undefined
export const frozen = (): readonly number[] => [1]

// Fields of inline object types anywhere: flagged.
export const greet = ({ name }: { name: string }) => name // expect: readonly-members
export const parse = (input: unknown) => (input as { message?: unknown }).message // expect: readonly-members
export const box = (): { value: number } => ({ value: 1 }) // expect: readonly-members
export const props = ({ title }: { readonly title: string }) => title

// A field of an interface or type alias is asked for readonly, not for a readonly array: the
// type is used in other files, where a library's signature can fix the array as mutable.
export interface Batch {
  readonly labels: string[]
  ids: number[] // expect: readonly-members
  readonly tags: readonly string[]
}
export type Upload = {
  readonly files: File[]
  names: Array<string> // expect: readonly-members
}

// An inline type whose file writes the field, or changes its array in place, describes
// data that changes: only what stays the same is asked for.
export const tally = (rows: ReadonlyArray<string>) => {
  const groups = new Map<string, { count: number; names: string[] }>() // expect: readonly-members
  for (const row of rows) {
    const group = groups.get(row) ?? { count: 0, names: [] }
    group.count += 1
    group.names.push(row)
    groups.set(row, group)
  }
  return groups
}

// A private class field the file never writes after the constructor: flagged.
export class Registry {
  private entries = new Map<string, number>() // expect: readonly-members
  #seen = new Set<string>() // expect: readonly-members
  private total = 0
  #hits = 0
  private readonly limit: number
  public label = 'registry'
  protected size = 0
  private started: boolean
  constructor(limit: number) {
    this.limit = limit
    this.started = false
  }
  record(key: string) {
    this.total += 1
    this.#hits++
    this.started = true
    this.entries.set(key, this.total)
    this.#seen.add(key)
    return this.limit + this.#hits + this.size
  }
}

// A type test compares types exactly, readonly included: left alone.
declare const expectTypeOf: <T>(value: T) => { readonly toEqualTypeOf: <U>() => void }
expectTypeOf({ count: 1 }).toEqualTypeOf<{ count: number }>()

// A field the file deletes, or writes through its computed key, changes: left alone.
export const withoutWorker = (navigatorLike: object) => {
  const copy = { ...navigatorLike }
  delete (copy as { serviceWorker?: unknown }).serviceWorker
  return copy
}
const INSTALLED = Symbol('installed')
export const install = () => {
  const globalReference = globalThis as { [INSTALLED]?: boolean }
  globalReference[INSTALLED] = true
}
export const markDirectly = () => {
  ;(globalThis as { [INSTALLED]?: boolean })[INSTALLED] = true
}
export const unmark = () => {
  delete (globalThis as { [INSTALLED]?: boolean })[INSTALLED]
}
// A cast read through its key on the spot is only read, though the file writes the key
// elsewhere: asked for readonly.
export const isInstalled = () => (globalThis as { [INSTALLED]?: boolean })[INSTALLED] // expect: readonly-members

// A private field the file deletes is written: left alone.
export class Cache {
  private pending?: Promise<void>
  clear() {
    delete this.pending
  }
}

// An array field handed to TanStack Table, whose options take mutable arrays: only the field
// is asked for readonly.
declare const useReactTable: (options: Readonly<{ data: string[]; columns: number[] }>) => void
export const NamesList = ({
  names,
  columns,
}: {
  names: string[] // expect: readonly-members
  columns: number[] // expect: readonly-members
  labels: string[] // expect: readonly-members
}) => {
  useReactTable({ data: names, columns })
}

// The same through a member or before `??`: only the field is asked for readonly.
export const ByMember = (props: { readonly entries: string[]; readonly widths: number[] }) => {
  useReactTable({ data: props.entries, columns: props.widths })
}
export const ByFallback = ({ rows, spans }: { readonly rows?: string[]; readonly spans: number[] }) => {
  useReactTable({ data: rows ?? [], columns: spans })
}
export const ByOr = ({ cells }: { readonly cells?: string[] }) => {
  useReactTable({ data: cells || [], columns: [] })
}
// After a name or member that may be missing, the right operand is handed over too.
export const ByOrBackup = ({ rows, backup }: { readonly rows?: string[]; readonly backup: string[] }) => {
  useReactTable({ data: rows || backup, columns: [] })
}
export const ByFallbackBackup = (props: { readonly rows?: string[]; readonly backup: string[] }) => {
  useReactTable({ data: props.rows ?? props.backup, columns: [] })
}
// A field that only appears after `||` on a literal is not handed to the table: still asked.
export const ByOrRight = ({ extra }: { readonly extra: string[] }) => { // expect: readonly-members
  useReactTable({ data: [] || extra, columns: [] })
}
// A field copied after the fallback hands the table a new array: still asked.
export const ByFallbackCopy = ({ rows, spare }: { readonly rows?: string[]; readonly spare: string[] }) => { // expect: readonly-members
  useReactTable({ data: rows ?? spare.slice(), columns: [] })
}
