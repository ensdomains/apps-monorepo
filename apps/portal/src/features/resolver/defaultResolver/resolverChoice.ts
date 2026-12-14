import { match } from 'ts-pattern'
import { type Address, getAddress, isAddress, isAddressEqual } from 'viem'

/** What the user has selected in a resolver choice field. */
export type ResolverChoiceDraft =
  | { readonly kind: 'default' }
  | { readonly kind: 'existing'; readonly address: Address }
  | { readonly kind: 'create' }
  | { readonly kind: 'paste'; readonly input: string }

/** Whether the connected wallet can write records on a pasted resolver for a new name. */
export type PastedResolverCheck =
  | 'pending'
  | 'writable'
  | 'not-writable'
  | 'unavailable'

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

/**
 * Turns the field's draft into a usable choice. A pasted address must be one
 * the wallet can write records on; until that is known the choice is blocked,
 * never assumed.
 */
export const resolveResolverChoice = ({
  draft,
  defaultResolver,
  pastedCheck,
}: {
  readonly draft: ResolverChoiceDraft
  readonly defaultResolver: Address
  readonly pastedCheck: PastedResolverCheck
}): ResolverChoiceOutcome =>
  match(draft)
    .returnType<ResolverChoiceOutcome>()
    .with({ kind: 'default' }, () => ({
      kind: 'ready',
      selection: { kind: 'resolver', address: defaultResolver },
    }))
    .with({ kind: 'existing' }, ({ address }) => ({
      kind: 'ready',
      selection: { kind: 'resolver', address },
    }))
    .with({ kind: 'create' }, () => ({
      kind: 'ready',
      selection: { kind: 'create' },
    }))
    .with({ kind: 'paste' }, ({ input }) => {
      const address = pastedResolverAddress(input)
      if (!address) return { kind: 'blocked', problem: 'invalid-address' }
      return match(pastedCheck)
        .returnType<ResolverChoiceOutcome>()
        .with('writable', () => ({
          kind: 'ready',
          selection: { kind: 'resolver', address },
        }))
        .with('pending', () => ({ kind: 'blocked', problem: 'checking' }))
        .with('not-writable', () => ({
          kind: 'blocked',
          problem: 'not-writable',
        }))
        .with('unavailable', () => ({
          kind: 'blocked',
          problem: 'check-failed',
        }))
        .exhaustive()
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

/** The write check's query state as a pasted-resolver check. */
export const toPastedResolverCheck = (query: {
  readonly isSuccess: boolean
  readonly isError: boolean
  readonly data: boolean | undefined
}): PastedResolverCheck => {
  if (query.isSuccess && query.data !== undefined)
    return query.data ? 'writable' : 'not-writable'
  return query.isError ? 'unavailable' : 'pending'
}
