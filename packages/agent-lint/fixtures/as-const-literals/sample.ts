declare const name: string
declare const extra: { readonly more: number }

export const NETWORKS = ['mainnet', 'sepolia'] // expect: as-const-literals
const LIMITS = { min: 3, max: -1, big: 2n, on: true, none: null } // expect: as-const-literals
export const ROWS = [{ id: 1, tags: ['a'] }, { id: 2, tags: ['b'] }] // expect: as-const-literals
export const TEMPLATE_KEYS = { label: `plain` } // expect: as-const-literals

export const FROZEN = ['mainnet', 'sepolia'] as const
export const TYPED: ReadonlyArray<string> = ['mainnet']
export const CHECKED = { min: 3 } satisfies Record<string, number>
export const EMPTY_LIST = []
export const EMPTY_RECORD = {}
export const WITH_NAME = [name, 'b']
export const WITH_SPREAD = { min: 1, ...extra }
export const WITH_SUBSTITUTION = { label: `hello ${name}` }
export const WITH_METHOD = { read: () => 1 }
export const WITH_EMPTY_INSIDE = [{ id: 1, tags: [] }]
let changing = ['a']
export const build = () => {
  const local = ['a', 'b']
  return [...local, ...changing, LIMITS]
}
changing = []

// A literal the file writes into is data that changes: left alone here, and the writes are
// agent/no-shared-mutation's.
const COUNTERS = { seen: 0, failed: 0 }
export const countSeen = () => {
  COUNTERS.seen += 1
}
const PENDING = ['first']
export const enqueue = (item: string) => {
  PENDING.push(item)
}
const NESTED = { totals: { seen: 0 } }
export const countNested = () => {
  NESTED.totals.seen++
}
const SLOTS = { first: 'a' }
export const clearSlot = (slot: 'first') => {
  delete SLOTS[slot]
}
const MERGED = { a: 1 }
export const merge = () => Object.assign(MERGED, { b: 2 })
// A literal only read, or a name that is only reassigned elsewhere, is still asked.
export const READ_ONLY = { seen: 0 } // expect: as-const-literals
export const total = () => READ_ONLY.seen + 1
export const OTHER = ['a'] // expect: as-const-literals
export const copyOther = () => [...OTHER].push('b')
