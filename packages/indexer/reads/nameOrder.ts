type NamePosition = Readonly<{
  key: string
  name: string
  servedExpiry: bigint | null
  createdAt: bigint | null
}>

// Bigname compares letters and digits first, so punctuation and symbols only break ties.
const collator = new Intl.Collator('en', { sensitivity: 'variant' })
const collationKey = (name: string) => name.replace(/[^\p{L}\p{N}]/gu, '')

const compareNames = (left: string, right: string): number =>
  collator.compare(collationKey(left), collationKey(right)) ||
  collator.compare(left, right) ||
  (left < right ? -1 : left > right ? 1 : 0)

const compareTimes = (left: bigint | null, right: bigint | null): number =>
  left === right
    ? 0
    : left === null || (right !== null && left < right)
      ? -1
      : 1

/** Null dates sort first ascending; ties always use ascending namehash. */
export const compareNamePositions =
  (field: 'name' | 'expiry' | 'created', dir: 'asc' | 'desc') =>
  (left: NamePosition, right: NamePosition): number => {
    const byField =
      field === 'name'
        ? compareNames(left.name, right.name)
        : field === 'expiry'
          ? compareTimes(left.servedExpiry, right.servedExpiry)
          : compareTimes(left.createdAt, right.createdAt)
    return (
      byField * (dir === 'asc' ? 1 : -1) ||
      (left.key < right.key ? -1 : left.key > right.key ? 1 : 0)
    )
  }
