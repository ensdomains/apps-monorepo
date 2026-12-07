import { useQueries } from '@tanstack/react-query'
import { profileDisplayQueryOptions } from '@/features/profile/service/profileDisplayQueryOptions'
import {
  profileExpiryDateFromSeconds,
  profileExpiryQuery,
} from '@/features/profile/service/profileExpiry'

/** The expiry of each of `names` that has been read, null for one that never expires; a name still unread is left out. */
export const useAncestorExpiries = (
  names: readonly string[],
): {
  readonly expiryOf: ReadonlyMap<string, Date | null>
  /** Whether one of them is still being read for the first time. */
  readonly isLoading: boolean
} =>
  useQueries({
    queries: names.map((name) => ({
      ...profileExpiryQuery(name),
      ...profileDisplayQueryOptions,
    })),
    combine: (results) => ({
      expiryOf: new Map(
        names.flatMap((name, index) => {
          const result = results[index]
          return result?.isSuccess
            ? [
                [
                  name,
                  profileExpiryDateFromSeconds(result.data.expiry),
                ] as const,
              ]
            : []
        }),
      ),
      isLoading: results.some((result) => result.isLoading),
    }),
  })
