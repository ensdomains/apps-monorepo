import { hasResolvedRecords } from '@ens-apps/utils/hasResolvedRecords'
import { useQueries, useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { type Address, isAddress, zeroAddress } from 'viem'
import { useConnection } from 'wagmi'
import { getEnsOwnerQueryOptions } from '@/features/profile/hooks/useEnsOwner'
import { getNameAvailabilityQueryOptions } from '@/features/profile/hooks/useNameAvailability'
import { getProfileQueryOptions } from '@/features/profile/hooks/useProfile'
import { useIsMobile } from '@/hooks/use-mobile'
import { getSupportsInterfacesQueryOptions } from '@/hooks/useSupportsInterfaces'
import { RESOLVER_INTERFACE_IDS } from '@/lib/constants/resolverInterfaceIds'
import { ensureEthSuffix } from '@/utils/ens/ensureEthSuffix'
import type { AddressNameItem } from '@/utils/names/addressNames'
import type { ProtocolVersion } from '@/utils/types'
import type { Suggestion } from '../utils/buildSearchSuggestions'
import {
  buildSearchSuggestions,
  getSearchNotice,
} from '../utils/buildSearchSuggestions'
import { filterAndSortOwnedNames } from '../utils/ownedNamesUtils'
import {
  buildSearchResultItems,
  isSubname,
  isVisibleSuggestion,
  needsAvailabilityCheck,
  type SearchResultItem,
  sortExactMatchFirst,
} from '../utils/searchResultsUtils'
import { getAddressNamesQueryOptions } from './useAddressNames'
import { useSuggestionTlds } from './useSuggestionTlds'

const MAX_OWNED_NAMES = 5

// Names the wallet owns, or owned until a grace it can still renew in.
const isOwnedName = ({ relations }: AddressNameItem) =>
  relations.includes('owner') || relations.includes('former_owner')

export type UseSearchResultsParams = {
  /** Trimmed search value */
  searchValue: string
  navigateToName: (name: string) => void
  navigateToAddress: (address: string) => void
  navigateToResolver: (address: string) => void
}

export type { SearchResultItem } from '../utils/searchResultsUtils'

export type UseSearchResultsReturn = {
  suggestions: readonly Suggestion[]
  ownerBySuggestionId: Map<
    string,
    | {
        owner: string
        registryAddress: string
        protocolVersion: ProtocolVersion
      }
    | null
    | undefined
  >
  /** IDs of ownerless subnames whose records resolve: offchain names. */
  readonly offchainNameIds: ReadonlySet<string>
  availableNames: Suggestion[]
  /** IDs of suggestions whose availability check is still in progress. */
  pendingAvailabilityIds: Set<string>
  ownedNamesFiltered: { name: string }[]
  /** Flat list in render order for keyboard nav (suggestions, then available, then owned). */
  allItems: SearchResultItem[]
  isTldsLoading: boolean
  hasAnySection: boolean
  /** Set when the input cannot be registered, e.g. a label under 3 characters. */
  readonly searchNotice: string | null
}

/**
 * Shared search results for both inline popover and Cmd+K modal.
 * Returns suggestions (with multi-TLD), owner lookup for avatars,
 * available-to-register names, and names the connected user owns.
 */
export const useSearchResults = ({
  searchValue,
  navigateToName,
  navigateToAddress,
  navigateToResolver,
}: UseSearchResultsParams): UseSearchResultsReturn => {
  const isMobile = useIsMobile()
  const { address: connectedAddress } = useConnection()
  const { validTlds, isLoading: isTldsLoading } = useSuggestionTlds(
    !!searchValue,
  )

  const searchedAddress = isAddress(searchValue, { strict: false })
    ? searchValue
    : undefined

  const { data: resolverInterfaces } = useQuery({
    ...getSupportsInterfacesQueryOptions({
      address: (searchedAddress ??
        '0x0000000000000000000000000000000000000000') as Address,
      interfaces: Object.values(RESOLVER_INTERFACE_IDS),
    }),
    enabled: !!searchedAddress,
  })

  const isResolver = resolverInterfaces?.some(Boolean) ?? false

  const suggestions = useMemo(
    () =>
      buildSearchSuggestions({
        value: searchValue,
        isMobile,
        navigateToAddress,
        navigateToName,
        navigateToResolver,
        isResolver,
        validTlds,
      }),
    [
      searchValue,
      isMobile,
      navigateToAddress,
      navigateToName,
      navigateToResolver,
      isResolver,
      validTlds,
    ],
  )

  const addressForOwned = connectedAddress ?? zeroAddress

  // The same read as the wallet's names list, so suggestions cost no request
  // of their own.
  const namesQuery = useQuery({
    ...getAddressNamesQueryOptions({ address: addressForOwned }),
    enabled: Boolean(connectedAddress),
  })

  const ownedNamesMerged = useMemo(
    () => (namesQuery.data ?? []).filter(isOwnedName),
    [namesQuery.data],
  )

  /** The name the input refers to exactly, e.g. "fox" and "fox.eth" both mean fox.eth. */
  const exactMatchName = useMemo(() => {
    const trimmed = searchValue.trim()
    return searchedAddress || !trimmed ? '' : ensureEthSuffix(trimmed)
  }, [searchValue, searchedAddress])

  /**
   * An owned name that the user typed exactly stays in "Suggestions" instead of
   * moving to "Names you own", so it is the first item and Enter selects it.
   */
  const hasExactMatchSuggestion = useMemo(
    () =>
      suggestions.some(
        (s) => s.inputValue.trim().toLowerCase() === exactMatchName,
      ),
    [suggestions, exactMatchName],
  )

  const ownedNamesFiltered = useMemo(
    () =>
      filterAndSortOwnedNames(ownedNamesMerged, searchValue, {
        max: MAX_OWNED_NAMES,
        exclude: hasExactMatchSuggestion ? exactMatchName : undefined,
      }),
    [searchValue, ownedNamesMerged, hasExactMatchSuggestion, exactMatchName],
  )

  /** Exclude suggestions for names the user already has in "Names you own" to avoid showing the same name twice. */
  const suggestionsFiltered = useMemo(() => {
    const ownedSet = new Set(
      ownedNamesFiltered.map((d) => d.name.trim().toLowerCase()),
    )
    return sortExactMatchFirst(
      suggestions.filter(
        (s) => !ownedSet.has(s.inputValue.trim().toLowerCase()),
      ),
      exactMatchName,
    )
  }, [suggestions, ownedNamesFiltered, exactMatchName])

  const nameSuggestions = useMemo(
    () => suggestionsFiltered.filter((s) => s.id.startsWith('name:')),
    [suggestionsFiltered],
  )

  const ownerQueries = useQueries({
    queries: nameSuggestions.map((s) =>
      getEnsOwnerQueryOptions({ name: s.inputValue }),
    ),
  })

  const visibleSuggestions = useMemo(() => {
    const hiddenIds = new Set(
      nameSuggestions
        .filter((s, i) => !isVisibleSuggestion(s.inputValue, ownerQueries[i]))
        .map((s) => s.id),
    )
    return suggestionsFiltered.filter((s) => !hiddenIds.has(s.id))
  }, [suggestionsFiltered, nameSuggestions, ownerQueries])

  // An offchain (CCIP-Read) subname has no registry owner but still resolves.
  const ownerlessSubnames = useMemo(
    () =>
      nameSuggestions.filter(
        (s, i) => ownerQueries[i]?.data === null && isSubname(s.inputValue),
      ),
    [nameSuggestions, ownerQueries],
  )

  const recordsQueries = useQueries({
    queries: ownerlessSubnames.map((s) =>
      getProfileQueryOptions({ name: s.inputValue }),
    ),
  })

  const offchainNameIds = useMemo(
    () =>
      new Set(
        ownerlessSubnames
          .filter((_, i) =>
            hasResolvedRecords(recordsQueries[i]?.data?.records),
          )
          .map((s) => s.id),
      ),
    [ownerlessSubnames, recordsQueries],
  )

  const pendingRecordsIds = useMemo(
    () =>
      new Set(
        ownerlessSubnames
          .filter((_, i) => recordsQueries[i]?.isPending)
          .map((s) => s.id),
      ),
    [ownerlessSubnames, recordsQueries],
  )

  const ownerBySuggestionId = useMemo(() => {
    const m = new Map<
      string,
      | {
          owner: string
          registryAddress: string
          protocolVersion: ProtocolVersion
        }
      | null
      | undefined
    >()
    nameSuggestions.forEach((s, i) => {
      const query = ownerQueries[i]
      // Unresolved until an ownerless subname's records settle.
      m.set(
        s.id,
        pendingRecordsIds.has(s.id)
          ? undefined
          : query?.isError
            ? null
            : query?.data,
      )
    })
    return m
  }, [nameSuggestions, ownerQueries, pendingRecordsIds])

  // Owner isn't a proxy for registered: an expired name keeps a registry entry
  // pointing at the NameWrapper, so it has an owner and is still available.
  const namesToCheckAvailability = useMemo(
    () => nameSuggestions.filter((s) => needsAvailabilityCheck(s.inputValue)),
    [nameSuggestions],
  )

  const availabilityQueries = useQueries({
    queries: namesToCheckAvailability.map((s) =>
      getNameAvailabilityQueryOptions({ name: s.inputValue }),
    ),
  })

  const availableNames = useMemo(
    () =>
      namesToCheckAvailability.filter(
        (_, i) => availabilityQueries[i]?.data?.isAvailable === true,
      ),
    [namesToCheckAvailability, availabilityQueries],
  )

  const pendingAvailabilityIds = useMemo(() => {
    const set = new Set<string>()
    namesToCheckAvailability.forEach((s, i) => {
      if (availabilityQueries[i]?.data === undefined) {
        set.add(s.id)
      }
    })
    return set
  }, [namesToCheckAvailability, availabilityQueries])

  const hasSuggestions = visibleSuggestions.length > 0
  const hasOwned = ownedNamesFiltered.length > 0
  const hasAnySection = hasSuggestions || hasOwned
  // Hold the length notice until a short name's owner lookup settles
  const searchNotice =
    hasAnySection || ownerQueries.some((q) => q.isPending)
      ? null
      : getSearchNotice(searchValue)

  const allItems = useMemo(
    () =>
      buildSearchResultItems({
        suggestions: visibleSuggestions,
        ownedNamesFiltered,
      }),
    [visibleSuggestions, ownedNamesFiltered],
  )

  return {
    suggestions: visibleSuggestions,
    ownerBySuggestionId,
    offchainNameIds,
    availableNames,
    pendingAvailabilityIds,
    ownedNamesFiltered,
    allItems,
    isTldsLoading,
    hasAnySection,
    searchNotice,
  }
}
