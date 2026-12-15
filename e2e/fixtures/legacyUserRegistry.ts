// Mainnet's UserRegistry v0, v1 and v2 as outdated implementations on the Sepolia fork (v1 is Sepolia's own; v0 and v2 host mainnet code with its own and its dependencies' addresses re-pointed).

import { type Address, getAddress, type Hex } from 'viem'
import legacyArtifact from '../contracts/artifacts/LegacyUserRegistry.json' with {
  type: 'json',
}
import { publicClient, testClient } from '../helpers/anvil-client.js'

export type RegistryVersion = 'v0' | 'v1' | 'v2'

export const LEGACY_REGISTRY_IMPLEMENTATIONS: Readonly<
  Record<RegistryVersion, Address>
> = {
  v0: '0x0F99e7Ea74903AfCB7224d0354fD7428A6f92917',
  v1: '0x9BD8a88719068D09ecee662f36C0E3856708366a',
  v2: '0xEa93AFf7375E8176053ab6ab36B57cab53CbF702',
}

// Mainnet address -> Sepolia address of the contracts the registry code calls.
const DEPENDENCIES: readonly (readonly [Address, Address])[] = [
  [
    '0x6f412ff4144d525f791777d3384e9a1b170492fb',
    '0x0f5b101b6fc626b9b210bb5e70f60f3dd9ca0d96',
  ],
  [
    '0x31e5e081fe38d15b3e8214ba5cb08dc4708b70ba',
    '0xed8246ff02203a4d4cb262bd78beaa7408a57cae',
  ],
]

const repoint = (code: string, from: Address, to: Address): string => {
  const needle = from.slice(2).toLowerCase()
  if (!code.includes(needle))
    throw new Error(`[legacyUserRegistry] ${from} is not in the code`)
  return code.split(needle).join(to.slice(2).toLowerCase())
}

const hostedCode = (version: 'v0' | 'v2'): Hex => {
  const { mainnetAddress, runtimeBytecode } = legacyArtifact[version]
  const host = LEGACY_REGISTRY_IMPLEMENTATIONS[version]
  return DEPENDENCIES.reduce(
    (code, [mainnet, sepolia]) => repoint(code, mainnet, sepolia),
    repoint(runtimeBytecode.toLowerCase(), getAddress(mainnetAddress), host),
  ) as Hex
}

/** Put mainnet's v0 and v2 code in place on the fork; v1 is already there. */
export async function installLegacyRegistryImplementations(): Promise<void> {
  for (const version of ['v0', 'v2'] as const) {
    const address = LEGACY_REGISTRY_IMPLEMENTATIONS[version]
    const bytecode = hostedCode(version)
    if ((await publicClient.getCode({ address })) !== bytecode)
      await testClient.setCode({ address, bytecode })
  }
}
