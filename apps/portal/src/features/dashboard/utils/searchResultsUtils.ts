import type { ResolvedEnsOwner } from '@/utils/ens/resolveEnsOwner'
import { isRegistrable } from '@/utils/ens/tldHelpers'
import type { Suggestion } from './buildSearchSuggestions'

const MIN_ETH_LABEL_LENGTH = 3

// Counts code points, as the registrar does
const isShortEthName = (name: string): boolean => {
  const [label = '', ...rest] = name.split('.')
  return (
    rest.length === 1 &&
    rest[0] === 'eth' &&
    [...label].length < MIN_ETH_LABEL_LENGTH
  )
}

// A short .eth name can't be registered, whatever the registrar says
export const needsAvailabilityCheck = (name: string): boolean =>
  isRegistrable(name) && !isShortEthName(name)

type OwnerLookup = {
  readonly data: ResolvedEnsOwner | undefined
  readonly isError: boolean
}

// A short .eth name exists only if owned; a failed lookup leaves it to the name page
export const isVisibleSuggestion = (
  name: string,
  ownerLookup: OwnerLookup | undefined,
): boolean =>
  !isShortEthName(name) ||
  ownerLookup?.isError === true ||
  Boolean(ownerLookup?.data)

/**
 * Flat item for keyboard nav and selection: suggestions, then owned names.
 */
export const isSubname = (name: string) => name.split('.').length > 2

export type SearchResultItem =
  | { type: 'suggestion'; value: string; suggestion: Suggestion }
  | { type: 'owned'; value: string; name: string }

export type BuildSearchResultItemsParams = {
  readonly suggestions: readonly Suggestion[]
  readonly ownedNamesFiltered: ReadonlyArray<{ name: string }>
}

/**
 * Builds the flat list of search result items in display order:
 * suggestions first, then owned names.
 */
export function buildSearchResultItems({
  suggestions,
  ownedNamesFiltered,
}: BuildSearchResultItemsParams): SearchResultItem[] {
  const items: SearchResultItem[] = []
  for (const s of suggestions) {
    items.push({ type: 'suggestion', value: s.id, suggestion: s })
  }
  for (const d of ownedNamesFiltered) {
    items.push({ type: 'owned', value: `owned:${d.name}`, name: d.name })
  }
  return items
}

/**
 * Moves the suggestion for `exactMatchName` to the front, keeping the relative
 * order of the rest. The exact match is what the user typed, so it must be the
 * first item Enter selects — ahead of other TLDs or available-to-register names.
 */
export function sortExactMatchFirst(
  suggestions: readonly Suggestion[],
  exactMatchName: string,
): readonly Suggestion[] {
  const index = suggestions.findIndex(
    (s) => s.inputValue.trim().toLowerCase() === exactMatchName,
  )
  const exactMatch = suggestions[index]
  if (index <= 0 || !exactMatch) return suggestions
  return [
    exactMatch,
    ...suggestions.slice(0, index),
    ...suggestions.slice(index + 1),
  ]
}
