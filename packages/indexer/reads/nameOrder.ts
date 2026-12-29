import { match } from 'ts-pattern'

type NamePosition = Readonly<{
  key: string
  name: string
  servedExpiry: bigint | null
  createdAt: bigint | null
}>

// Bigname compares letters and digits first, so punctuation and symbols only break ties.
const collator = new Intl.Collator('en', { sensitivity: 'variant' })
const collationKey = (name: string) => name.replace(/[^\p{L}\p{N}]/gu, '')

const compareStrings = (left: string, right: string) =>
  Number(left > right) - Number(left < right)

const compareNames = (left: string, right: string): number =>
  collator.compare(collationKey(left), collationKey(right)) ||
  collator.compare(left, right) ||
  compareStrings(left, right)

const compareTimes = (left: bigint | null, right: bigint | null): number =>
  match([left, right] as const)
    .when(
      ([a, b]) => a === b,
      () => 0,
    )
    .when(
      ([a, b]) => a === null || (b !== null && a < b),
      () => -1,
    )
    .otherwise(() => 1)

/** Null dates sort first ascending; ties always use ascending namehash. */
export const compareNamePositions =
  (field: 'name' | 'expiry' | 'created', dir: 'asc' | 'desc') =>
  (left: NamePosition, right: NamePosition): number => {
    const byField = match(field)
      .with('name', () => compareNames(left.name, right.name))
      .with('expiry', () => compareTimes(left.servedExpiry, right.servedExpiry))
      .with('created', () => compareTimes(left.createdAt, right.createdAt))
      .exhaustive()
    return (
      byField * (dir === 'asc' ? 1 : -1) || compareStrings(left.key, right.key)
    )
  }
