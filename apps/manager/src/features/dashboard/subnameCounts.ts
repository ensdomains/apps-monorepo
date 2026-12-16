import { match, P } from 'ts-pattern'

/** A row's owned subnames: `pending` until they are read, `unavailable` when the read failed. */
export type SubnameCount = number | 'pending' | 'unavailable'

/** Zero shows nothing, so a failed read must not look like it. */
export const isSubnameCountShown = (
  count: SubnameCount | undefined,
): count is SubnameCount => count !== undefined && count !== 0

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
