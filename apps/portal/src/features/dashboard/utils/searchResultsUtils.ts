import { isRegistrable } from '@/utils/ens/tldHelpers'
import { validateNameLength } from '@/utils/token/nameValidation'
import type { Suggestion } from './buildSearchSuggestions'

// A short .eth name like on.eth can't be registered, whatever the registrar says
export const needsAvailabilityCheck = (name: string): boolean =>
  isRegistrable(name) && validateNameLength(name) === null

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
