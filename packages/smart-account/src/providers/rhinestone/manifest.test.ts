import { getAddress } from 'viem'
import { mainnet, sepolia } from 'viem/chains'
import { describe, expect, it } from 'vitest'
import { DESTINATION_CONTRACTS, getDestinationContracts } from './manifest'

/**
 * Guards against a mis-checksummed contract address reaching viem, which
 * rejects a mixed-case address whose EIP-55 checksum does not match with
 * `Address "0x…" is invalid` — at transaction-submission time, in the user's
 * wallet.
 *
 * Nothing else catches it: a wrong-case character type-checks, lints, and even
 * works under `cast`, which does not verify checksums. Addresses sourced from
 * ensjs are already canonical; the risk is entirely in the literals typed here
 * by hand from a deployment doc.
 */
const expectChecksummed = (label: string, address: string) => {
  expect(
    () => getAddress(address),
    `${label} is not a valid address`,
  ).not.toThrow()
  expect(getAddress(address), `${label} is not EIP-55 checksummed`).toBe(
    address,
  )
}

// Generic over the per-chain table type: the contract tables are interfaces,
// which have no index signature and so do not satisfy `Record<string, unknown>`.
const addressEntriesOf = <T extends object>(table: Record<number, T>) =>
  Object.entries(table).flatMap(([chainId, contracts]) =>
    Object.entries(contracts as Record<string, unknown>).flatMap(
      ([name, value]) =>
        typeof value === 'string'
          ? [[`${chainId}.${name}`, value] as const]
          : [],
    ),
  )

describe('remediated Sepolia destination manifest', () => {
  it('pins the complete migration namespace and current HCA deployment', () => {
    const contracts = getDestinationContracts(sepolia.id)

    expect(contracts).toEqual({
      standaloneHcaFactory: '0x28Fff1372621B49A54f21b68BAa77991BA7AbF5a',
      standaloneHcaImplementation: '0x33A32aecf5309Da11d03bf21478e6B7c41D9F75e',
      hcaOwnerAndSessionValidator: '0xD7B6F9a5778354791184EBdaC88C68e8D737730a',
      verifiableFactory: '0x85dd30ad2F0aB38a1e30512Ca086F2b64c37Ec2e',
      verifiableFactoryProxyLogic: '0x9F055d8fAec47A2255EEB6fEF42DaC3ee834aFB6',
      verifiableFactoryDeployBlock: 12_287_099n,
      permissionedResolverImpl: '0x2D686e0a740E7bAE291e2eBb342f0222a1cCFE9c',
      ethRegistrar: '0xCb652D346b20CddECcae9083Bcf4B3A0a7999E4c',
      ethRegistry: '0x8883AD83d864B980E4E59616064435a3E4e13Da0',
      rootRegistry: '0x256E2630f8d137066320Be9c5cD8fa9766E428F0',
      migrationHelper: '0x20abFAC81b953Bf291422E167BD30De978c9a0Af',
      unlockedMigrationController: '0x2EF97622168416501795149d14Ca7c7ae9f5BD47',
      lockedMigrationController: '0x9D922711A70A824c56aEeBF23CEe08b016779D7F',
      publicResolverSet: '0xBEc5CDa9e4fA356680779Ef7a7A94b7743A0a56E',
      userRegistryImpl: '0xFBF40D9Eb1938c88609144C0307343A0fF42D1F1',
      userRegistryFactory: '0x85dd30ad2F0aB38a1e30512Ca086F2b64c37Ec2e',
      userRegistryFactoryProxyLogic:
        '0x9F055d8fAec47A2255EEB6fEF42DaC3ee834aFB6',
      wrapperRegistryImpl: '0x5e3F47539C2f3792a8eBF71E420F957dDf07f5DC',
      publicResolverV2: '0x744dA9061F3Bfb2e4FBfBC76d312B590126b471C',
      defaultReverseRegistrarHcaAdapter:
        '0x5ACBA9eC61155bB73399fd10db66Dd480419B9Fa',
      reverseRegistrarHcaAdapter: '0xd882ee8e4FAE38eB6BA86dfb7C858c57a7548550',
      legacyRegistry: '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e',
      usdc: '0xF1ec463D35890E30A0cC58250DB3D10Da59966D6',
      sessionAuthorizationDomain: {
        name: 'ENS HCA Authorization',
        version: '1',
      },
    })
  })

  it('contains only checksummed addresses alongside the bigint deploy block', () => {
    const contracts = getDestinationContracts(sepolia.id)
    expect(contracts.verifiableFactoryDeployBlock).toBe(12_287_099n)

    for (const [label, address] of addressEntriesOf(DESTINATION_CONTRACTS)) {
      expectChecksummed(label, address)
    }
  })
})

describe('mainnet destination manifest', () => {
  it('pins the complete migration namespace and current HCA deployment', () => {
    const contracts = getDestinationContracts(mainnet.id)

    expect(contracts).toEqual({
      standaloneHcaFactory: '0x742bf21897a78e2C98cC5f5C5473A370a081e561',
      standaloneHcaImplementation: '0x116F462FA078ec0009e9b25DCd60309E70aaC4F4',
      hcaOwnerAndSessionValidator: '0xa818428ed2F3F949bdc71b8A15bDD7B5D27ce938',
      verifiableFactory: '0x77510ba162dfeA3d8989E3f0928a691B345730D2',
      verifiableFactoryProxyLogic: '0x8E77da0dAb32EfCc1C75e0Bd0e17680EBe0b1414',
      verifiableFactoryDeployBlock: 26_105_299n,
      permissionedResolverImpl: '0x565b0F456a04Ac9b48758190e90030623Cff57C5',
      ethRegistrar: '0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81',
      ethRegistry: '0xf60aba43E1f7F3DAB1186Ff03B561401C9Df85E2',
      rootRegistry: '0x2553c09bE6447BeFfdB86FA622ad41fB8f77A91e',
      migrationHelper: '0x6c8452AFc6043b5aF32eb345A8135108906F07ee',
      unlockedMigrationController: '0xaB821Ca676CF2e0790Fa273526a165CFa86aEB64',
      lockedMigrationController: '0x3ceA18620883a69ED349B23328A3B6302598e51A',
      publicResolverSet: '0xfFCedA021CBDF20f1a66ebbef32E49d208cAbf62',
      userRegistryImpl: '0x3269b830b61b3186Dc6d2f57Cab118E2FBC3E2df',
      userRegistryFactory: '0x6B9BCAAd92b05ED24D3e01950048B73E8633053F',
      userRegistryFactoryProxyLogic:
        '0x573a82d5EB7C88d041056168678bF328fe3520c0',
      wrapperRegistryImpl: '0xe86A4ef4d7A210aAA1d6A9594fC7Add7cD2Cf888',
      publicResolverV2: '0x66f9F566fF2f26309C1Bd9134388478A801dA3e1',
      defaultReverseRegistrarHcaAdapter:
        '0xd86E32499eCAFe9c181dd7410f93A1a9bB61ef0d',
      reverseRegistrarHcaAdapter: '0x349151735790269a9C14668B58D7C83b5ecb9607',
      legacyRegistry: '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e',
      usdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    })
  })
})
