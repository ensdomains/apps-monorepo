import { TaggedError } from '@ens-apps/utils/neverthrow'
import { err, ok, type Result } from 'neverthrow'

/** How many resolvers one account can move through before registration refuses. */
export const MAX_RESOLVER_NONCES = 8

/** What the chain says about the account's resolver at one salt nonce. */
export type ResolverNonceFacts = {
  readonly deployed: boolean
  /** Whether the account still holds the roles registration needs there. */
  readonly hasRequiredRoles: boolean
}

/** Facts for choosing a registration resolver; phase 2 adds candidate resolvers checked ahead of `nonces`. */
export type RegistrationResolverFacts = {
  /** Index = salt nonce, read from 0 up to the first undeployed one. */
  readonly nonces: readonly ResolverNonceFacts[]
}

/** The resolver a registration uses: one it already has, or a new one to deploy. */
export type RegistrationResolverChoice =
  | { readonly type: 'reuse'; readonly nonce: bigint }
  | { readonly type: 'deploy'; readonly nonce: bigint }

export class ResolverNonceLimitError extends TaggedError(
  'ResolverNonceLimitError',
)<{ message: string; cause: unknown }> {}

/** Reuse the highest deployed nonce while it still grants the roles, else deploy the next. */
export const chooseRegistrationResolver = ({
  nonces,
}: RegistrationResolverFacts): Result<
  RegistrationResolverChoice,
  ResolverNonceLimitError
> => {
  const current = nonces.reduce(
    (highest, { deployed }, nonce) => (deployed ? nonce : highest),
    -1,
  )
  if (current === -1) return ok({ type: 'deploy', nonce: 0n })
  if (nonces[current]?.hasRequiredRoles) {
    return ok({ type: 'reuse', nonce: BigInt(current) })
  }
  const next = current + 1
  if (next >= MAX_RESOLVER_NONCES) {
    return err(
      new ResolverNonceLimitError({
        message: `None of this account's ${MAX_RESOLVER_NONCES} resolvers grants it the roles registration needs`,
        cause: { highestDeployedNonce: current },
      }),
    )
  }
  return ok({ type: 'deploy', nonce: BigInt(next) })
}
