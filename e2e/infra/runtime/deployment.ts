export const ENSJS_CONSUMERS = [
  'apps/manager',
  'packages/config',
  'packages/smart-account',
  'e2e',
] as const

// Match the pinned bigname manifests for the December 2026 Sepolia deployment.
type Contract = { readonly address: string }
export type Deployment = {
  readonly ensRegistry: Contract
  readonly ensEthRegistrar: Contract
  readonly usdc: Contract
  readonly dai: Contract
}
export function checkDeployment(
  forkBlock: number,
  projects: Readonly<Record<string, Deployment>>,
) {
  if (forkBlock < 12_287_625) {
    throw new Error(
      'Sepolia fork block precedes the December resolver switch. Use a checkout with the December deployment and its matching e2e/infra/fork-block.',
    )
  }
  for (const project of ENSJS_CONSUMERS) {
    const contracts = projects[project]
    if (
      contracts?.ensRegistry?.address?.toLowerCase() !==
        '0x8883ad83d864b980e4e59616064435a3e4e13da0' ||
      contracts?.ensEthRegistrar?.address?.toLowerCase() !==
        '0xcb652d346b20cddeccae9083bcf4b3a0a7999e4c'
    ) {
      throw new Error(
        `ENSjs in ${project} does not match bigname. Use the December Sepolia checkout with matching workspace dependencies.`,
      )
    }
  }
  return projects.e2e
}
