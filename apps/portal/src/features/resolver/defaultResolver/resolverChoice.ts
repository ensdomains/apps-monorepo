import { match } from 'ts-pattern'
import { type Address, getAddress, isAddress, isAddressEqual } from 'viem'

/** What the user has selected in a resolver choice field. */
export type ResolverChoiceDraft =
  | { readonly kind: 'default' }
  | { readonly kind: 'existing'; readonly address: Address }
  | { readonly kind: 'create' }
  | { readonly kind: 'paste'; readonly input: string }

/** Whether the connected wallet can make registration's `setAddress` call on a resolver. */
export type ResolverWriteCheck =
  | 'pending'
  | 'writable'
  | 'not-writable'
  | 'unavailable'

/** A code read for the address under check. */
export type ResolverCodeRead = 'pending' | 'failed' | 'present' | 'absent'

/** The `setAddress` dry-run for the address under check. Empty code makes this lie. */
export type ResolverWriteRead = 'pending' | 'failed' | 'yes' | 'no'

/** A choice ready to use: a resolver that exists, or a new one to deploy. */
export type ResolverSelection =
  | { readonly kind: 'resolver'; readonly address: Address }
  | { readonly kind: 'create' }

export type ResolverChoiceProblem =
  | 'invalid-address'
  | 'checking'
  | 'not-writable'
  | 'check-failed'

export type ResolverChoiceOutcome =
  | { readonly kind: 'ready'; readonly selection: ResolverSelection }
  | { readonly kind: 'blocked'; readonly problem: ResolverChoiceProblem }

/** The pasted text as an address, or null while it is not one. */
export const pastedResolverAddress = (input: string): Address | null => {
  const trimmed = input.trim()
  return isAddress(trimmed, { strict: false }) ? getAddress(trimmed) : null
}

/** The address this draft would use. Create names none; a paste names one only once it parses. */
export const resolverUnderCheck = (
  draft: ResolverChoiceDraft,
  defaultResolver: Address | null,
): Address | null =>
  match(draft)
    .returnType<Address | null>()
    .with({ kind: 'create' }, () => null)
    .with({ kind: 'existing' }, ({ address }) => address)
    .with({ kind: 'paste' }, ({ input }) => pastedResolverAddress(input))
    .with({ kind: 'default' }, () => defaultResolver)
    .exhaustive()

const readyResolver = (address: Address): ResolverChoiceOutcome => ({
  kind: 'ready',
  selection: { kind: 'resolver', address },
})

/** An address is usable only once `writeCheck` says the wallet can write there. */
const fromWriteCheck = (
  address: Address,
  writeCheck: ResolverWriteCheck,
): ResolverChoiceOutcome =>
  match(writeCheck)
    .returnType<ResolverChoiceOutcome>()
    .with('writable', () => readyResolver(address))
    .with('pending', () => ({ kind: 'blocked', problem: 'checking' }))
    .with('not-writable', () => ({ kind: 'blocked', problem: 'not-writable' }))
    .with('unavailable', () => ({ kind: 'blocked', problem: 'check-failed' }))
    .exhaustive()

/** The default, a listed resolver and a paste all wait on the write check. Create does not: registration deploys it. */
export const resolveResolverChoice = ({
  draft,
  defaultResolver,
  writeCheck,
}: {
  readonly draft: ResolverChoiceDraft
  readonly defaultResolver: Address
  readonly writeCheck: ResolverWriteCheck
}): ResolverChoiceOutcome =>
  match(draft)
    .returnType<ResolverChoiceOutcome>()
    .with({ kind: 'create' }, () => ({
      kind: 'ready',
      selection: { kind: 'create' },
    }))
    .with({ kind: 'default' }, () =>
      fromWriteCheck(defaultResolver, writeCheck),
    )
    .with({ kind: 'existing' }, ({ address }) =>
      fromWriteCheck(address, writeCheck),
    )
    .with({ kind: 'paste' }, ({ input }) => {
      const address = pastedResolverAddress(input)
      if (!address) return { kind: 'blocked', problem: 'invalid-address' }
      return fromWriteCheck(address, writeCheck)
    })
    .exhaustive()

/** The resolvers to list besides the default: the wallet's own first, then the rest, each once. */
export const otherResolverOptions = (
  walletResolvers: readonly Address[],
  defaultResolver: Address,
  walletResolver: Address,
): Address[] =>
  [walletResolver, ...walletResolvers].filter(
    (address, index, all) =>
      !isAddressEqual(address, defaultResolver) &&
      all.findIndex((other) => isAddressEqual(other, address)) === index,
  )

/**
 * A name nobody registers, used to check a pasted default: on it only
 * resolver-wide grants can let the wallet write, as on any future name.
 */
export const DEFAULT_RESOLVER_PROBE_NAME = 'default-resolver-check.eth'

type FlagQuery = {
  readonly isSuccess: boolean
  readonly isError: boolean
  /** A read in flight, including a re-read over a cached answer. */
  readonly isFetching: boolean
  readonly data: boolean | undefined
}

type FlagRead = 'yes' | 'no' | 'pending' | 'failed'

const flagRead = (query: FlagQuery): FlagRead =>
  match(query)
    .returnType<FlagRead>()
    // A cached answer may predate a deploy or a role change, so it does not count until re-read.
    .with({ isFetching: true }, () => 'pending')
    .with({ isSuccess: true, data: true }, () => 'yes')
    .with({ isSuccess: true, data: false }, () => 'no')
    .with({ isError: true }, () => 'failed')
    .otherwise(() => 'pending')

/** The code query as a code read. Success with no boolean is still pending. */
export const codeReadFromQuery = (query: FlagQuery): ResolverCodeRead =>
  match(flagRead(query))
    .returnType<ResolverCodeRead>()
    .with('yes', () => 'present')
    .with('no', () => 'absent')
    .with('pending', 'failed', (read) => read)
    .exhaustive()

/** The write dry-run as a write read. Success with no boolean is still pending. */
export const writeReadFromQuery = (query: FlagQuery): ResolverWriteRead =>
  flagRead(query)

/** No contract is not writable: a dry run succeeds on empty code. The wallet's own resolver is deployed on first use, so it is. */
export const checkResolverAddress = ({
  address,
  walletResolver,
  code,
  write,
}: {
  readonly address: Address
  readonly walletResolver: Address | null
  readonly code: ResolverCodeRead
  readonly write: ResolverWriteRead
}): ResolverWriteCheck =>
  match(code)
    .returnType<ResolverWriteCheck>()
    .with('pending', () => 'pending')
    .with('failed', () => 'unavailable')
    .with('absent', () =>
      walletResolver !== null && isAddressEqual(address, walletResolver)
        ? 'writable'
        : 'not-writable',
    )
    .with('present', () =>
      match(write)
        .returnType<ResolverWriteCheck>()
        .with('pending', () => 'pending')
        .with('failed', () => 'unavailable')
        .with('yes', () => 'writable')
        .with('no', () => 'not-writable')
        .exhaustive(),
    )
    .exhaustive()
