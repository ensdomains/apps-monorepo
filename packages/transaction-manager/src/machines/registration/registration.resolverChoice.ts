import type { Address } from 'viem'

/**
 * Which resolver a new name gets. `wallet` is the wallet's own resolver at its
 * fixed address (deployed on first use); `existing` is one that must already
 * be deployed; `new` deploys a fresh resolver with its own salt.
 */
export type ResolverChoice =
  | { readonly kind: 'wallet' }
  | { readonly kind: 'existing'; readonly address: Address }
  | { readonly kind: 'new'; readonly salt: bigint }

/** How the run finds the resolver: an address it reads, or a salt it deploys with. */
export type ResolverPlan =
  | { readonly kind: 'given'; readonly address: Address }
  | { readonly kind: 'deployable'; readonly salt?: bigint }

/** No choice keeps the behaviour from before the choice existed: the wallet's own resolver. */
export const planResolver = (
  choice: ResolverChoice | undefined,
): ResolverPlan => {
  if (!choice || choice.kind === 'wallet') return { kind: 'deployable' }
  if (choice.kind === 'existing')
    return { kind: 'given', address: choice.address }
  return { kind: 'deployable', salt: choice.salt }
}

/** The salt a deploy for this choice uses; undefined means the wallet's fixed salt. */
export const deploySaltOf = (
  choice: ResolverChoice | undefined,
): bigint | undefined => (choice?.kind === 'new' ? choice.salt : undefined)
