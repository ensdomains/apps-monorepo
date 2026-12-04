import { match, P } from 'ts-pattern'

/** A row's owned subnames: `pending` until they are read, `unavailable` when the read failed. */
export type SubnameCount = number | 'pending' | 'unavailable'
export type ShownSubnameCount = number | 'pending'

/** Zero and an unavailable count show nothing; the list explains a failed read. */
export const isSubnameCountShown = (
  count: SubnameCount | undefined,
): count is ShownSubnameCount =>
  count === 'pending' || (typeof count === 'number' && count > 0)

const ancestorsOf = (name: string): readonly string[] =>
  name
    .split('.')
    .slice(1)
    .map((_, index, labels) => labels.slice(index).join('.'))

/** How many of `names` sit below each name, at any depth. */
export const countSubnames = (
  names: readonly string[],
): ReadonlyMap<string, number> =>
  Array.from(new Set(names))
    .flatMap(ancestorsOf)
    .reduce(
      (counts, ancestor) =>
        counts.set(ancestor, (counts.get(ancestor) ?? 0) + 1),
      new Map<string, number>(),
    )

/** Counts from an earlier read still stand when a refetch fails. */
export const getSubnameCount = (
  {
    data,
    isError,
  }: {
    readonly data: ReadonlyMap<string, number> | undefined
    readonly isError: boolean
  },
  name: string,
): SubnameCount =>
  match({ data, isError })
    .returnType<SubnameCount>()
    .with({ data: P.nonNullable }, ({ data: counts }) => counts.get(name) ?? 0)
    .with({ isError: true }, () => 'unavailable')
    .otherwise(() => 'pending')
