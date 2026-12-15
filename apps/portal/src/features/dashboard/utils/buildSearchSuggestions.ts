import { type Address, checksumAddress, isAddress } from 'viem'
import { ensureEthSuffix } from '@/utils/ens/ensureEthSuffix'
import { truncateAddress } from '@/utils/formatting/truncateAddress'
import { isValidEnsName } from '@/utils/token/isNormalized'

export type Suggestion = {
  id: string
  label: string
  description: string
  inputValue: string
  action: () => void
}

type NavigateToAddress = (address: string) => void
type NavigateToName = (name: string) => void
type NavigateToResolver = (address: string) => void

type BuildSuggestionsOptions = {
  value: string
  isMobile: boolean
  navigateToAddress: NavigateToAddress
  navigateToName: NavigateToName
  navigateToResolver?: NavigateToResolver
  /** When true, the searched address supports resolver interfaces. */
  isResolver?: boolean
  /** When set and value is a single label (no dots), suggest label.tld for each valid TLD. */
  validTlds?: readonly string[]
}

const SHORT_LABEL_NOTICE = 'Names are at least 3 characters'

/**
 * Returns a notice when the input is a 2LD whose label is too short to
 * register. The 3-character minimum is a .eth registrar rule, and subnames
 * have no minimum, so both are left alone.
 */
export const getSearchNotice = (value: string): string | null => {
  const [label = '', ...rest] = value.trim().toLowerCase().split('.')
  if (rest.length > 1) return null
  if (rest[0] !== undefined && !'eth'.startsWith(rest[0])) return null

  const length = [...label].length
  return length > 0 && length < 3 ? SHORT_LABEL_NOTICE : null
}

// Search offers a label under 3 characters only as a .eth name
const getShortEthNames = (label: string, tldPart: string): string[] => {
  const name = `${label}.eth`
  return 'eth'.startsWith(tldPart) && isValidEnsName(name) ? [name] : []
}

type AddressSuggestionOptions = Pick<
  BuildSuggestionsOptions,
  'isMobile' | 'navigateToAddress' | 'navigateToResolver' | 'isResolver'
>

const buildAddressSuggestion = (
  checksum: Address,
  {
    isMobile,
    navigateToAddress,
    navigateToResolver,
    isResolver,
  }: AddressSuggestionOptions,
): Suggestion => {
  const label = isMobile ? truncateAddress(checksum) : checksum
  if (isResolver && navigateToResolver) {
    return {
      id: `resolver:${checksum}`,
      label,
      description: 'View resolver details',
      inputValue: checksum,
      action: () => navigateToResolver(checksum),
    }
  }
  return {
    id: `address:${checksum}`,
    label,
    description: 'View address details',
    inputValue: checksum,
    action: () => navigateToAddress(checksum),
  }
}

const keepValidNames = (names: readonly string[]): string[] =>
  names.filter((name) => isValidEnsName(name))

const isTldPrefix = (part: string, validTlds?: readonly string[]) =>
  part === '' || (validTlds ?? []).some((tld) => tld.startsWith(part))

const getSubnameNames = (
  value: string,
  dotCount: number,
  validTlds?: readonly string[],
): string[] => {
  const lastDotIndex = value.lastIndexOf('.')
  const afterLastDot = value.slice(lastDotIndex + 1)
  const beforeLastDot = value.slice(0, lastDotIndex)
  const knownTlds = validTlds ?? ['eth']

  if (knownTlds.includes(afterLastDot)) return keepValidNames([value])

  // Part after last dot is a partial TLD (e.g. "test.florin.e" → "eth")
  if (dotCount >= 2 && isTldPrefix(afterLastDot, validTlds)) {
    return keepValidNames(
      knownTlds
        .filter((tld) => tld.startsWith(afterLastDot))
        .map((tld) => `${beforeLastDot}.${tld}`),
    )
  }

  // Suffix doesn't look like a TLD — suggest as-is and with .eth appended
  return keepValidNames([value, `${value}.eth`])
}

const getLabelUnderTldsNames = (
  label: string,
  tldPart: string,
  validTlds: readonly string[],
): string[] => {
  const tlds =
    tldPart === ''
      ? validTlds
      : [
          'eth',
          ...validTlds.filter(
            (tld) => tld !== 'eth' && tld.startsWith(tldPart),
          ),
        ]
  return keepValidNames(tlds.map((tld) => `${label}.${tld}`))
}

const getFallbackNames = (value: string): string[] => {
  const valueWithEthSuffix = ensureEthSuffix(value)
  const addsEthSuffix = !value.endsWith('.eth') && valueWithEthSuffix !== value
  return keepValidNames(addsEthSuffix ? [value, valueWithEthSuffix] : [value])
}

/**
 * Pure function to build search suggestions from user input
 * Handles both Ethereum addresses and ENS names
 *
 * @param options - Configuration object
 * @returns Array of suggestions to display
 */
export const buildSearchSuggestions = ({
  value,
  isMobile,
  navigateToAddress,
  navigateToName,
  navigateToResolver,
  isResolver,
  validTlds,
}: BuildSuggestionsOptions): Suggestion[] => {
  const trimmedValue = value.trim()
  if (!trimmedValue) return []

  // Check if input is a valid Ethereum address
  if (isAddress(trimmedValue, { strict: false })) {
    try {
      const checksum = checksumAddress(trimmedValue as Address)
      return [
        buildAddressSuggestion(checksum, {
          isMobile,
          navigateToAddress,
          navigateToResolver,
          isResolver,
        }),
      ]
    } catch {
      return []
    }
  }

  // Input is NOT a valid address, treat it as an ENS name
  const lowercaseValue = trimmedValue.toLowerCase()
  const dotCount = lowercaseValue.split('.').length - 1
  const firstDotIndex = lowercaseValue.indexOf('.')
  const afterFirstDot =
    firstDotIndex >= 0 ? lowercaseValue.slice(firstDotIndex + 1) : ''
  const labelBeforeFirstDot =
    firstDotIndex >= 0 ? lowercaseValue.slice(0, firstDotIndex) : lowercaseValue

  const createNameSuggestion = (name: string): Suggestion => {
    const displayLabel = isMobile ? truncateAddress(name, 18, 8) : name
    return {
      id: `name:${name}`,
      label: displayLabel,
      description: 'View ENS name details',
      inputValue: name,
      action: () => navigateToName(name),
    }
  }

  // Subname: 2+ dots (e.g. "test.florin.eth") or 1 dot where the suffix
  // isn't a TLD prefix (e.g. "test.florin" — "florin" doesn't match any TLD).
  const isSubname =
    dotCount >= 2 ||
    (dotCount === 1 &&
      afterFirstDot !== '' &&
      !isTldPrefix(afterFirstDot, validTlds))

  if (!isSubname && [...labelBeforeFirstDot].length < 3) {
    return getShortEthNames(labelBeforeFirstDot, afterFirstDot).map(
      createNameSuggestion,
    )
  }

  if (isSubname) {
    return getSubnameNames(lowercaseValue, dotCount, validTlds).map(
      createNameSuggestion,
    )
  }

  // Multi-TLD mode for single labels (0 dots) or label + partial TLD (1 dot).
  if (validTlds?.length && labelBeforeFirstDot.length > 0) {
    return getLabelUnderTldsNames(
      labelBeforeFirstDot,
      afterFirstDot,
      validTlds,
    ).map(createNameSuggestion)
  }

  // Fallback (no validTlds): suggest as-is if valid, plus .eth version
  return getFallbackNames(lowercaseValue).map(createNameSuggestion)
}
