import type { DedicatedResolverPlan } from '@ens-apps/transaction-manager'

/** The step list's resolver: the plan fixed at start wins; `read` is a successful read only. */
export const walletResolverSteps = ({
  planned,
  read,
}: {
  readonly planned: DedicatedResolverPlan | null
  readonly read: DedicatedResolverPlan | undefined
}) => {
  const plan = planned ?? read
  return {
    resolverAddress: plan?.resolverAddress,
    /** The nonce the machine deploys at, so the estimate matches it. */
    deployNonce: plan?.nonce ?? 0n,
    shouldDeploy: plan ? !plan.deployed : false,
    isDeployed: plan?.deployed ?? false,
  }
}
