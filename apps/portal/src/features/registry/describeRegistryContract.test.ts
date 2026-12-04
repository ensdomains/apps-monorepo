import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import { ensChain } from '@/lib/wagmi'
import { describeRegistryContract } from './describeRegistryContract'

const ETH_REGISTRY = getChainContractAddress({
  chain: ensChain,
  contract: 'ensRegistry',
})
const ROOT = '0x2222222222222222222222222222222222222222' as Address
const OTHER = '0x1111111111111111111111111111111111111111' as Address

describe('describeRegistryContract', () => {
  it('names the .eth registry by the deployment address', () => {
    expect(
      describeRegistryContract({
        address: ETH_REGISTRY,
        rootAddress: ROOT,
        isUntrusted: false,
        isVerified: false,
      }).type,
    ).toBe('Official ENS V2 .eth registry')
  })

  it('names the root registry by the address .eth hangs off', () => {
    expect(
      describeRegistryContract({
        address: ROOT,
        rootAddress: ROOT,
        isUntrusted: false,
        isVerified: false,
      }).type,
    ).toBe('Official ENS V2 root registry')
  })

  it('does not take an unnamed registry for the root', () => {
    expect(
      describeRegistryContract({
        address: OTHER,
        rootAddress: ROOT,
        isUntrusted: false,
        isVerified: true,
      }).type,
    ).toBe('Verified ENS V2 permissioned registry')
  })

  it('names nothing root while the root address is unknown', () => {
    expect(
      describeRegistryContract({
        address: OTHER,
        rootAddress: null,
        isUntrusted: false,
        isVerified: true,
      }).type,
    ).toBe('Verified ENS V2 permissioned registry')
  })

  it('labels a registry the factory verifies as a verified permissioned one', () => {
    const description = describeRegistryContract({
      address: OTHER,
      rootAddress: ROOT,
      isUntrusted: false,
      isVerified: true,
    })

    expect(description.type).toBe('Verified ENS V2 permissioned registry')
    expect(description.docsHref).toBe(
      'https://docs.ens.domains/contracts/ensv2/overview/',
    )
  })

  it('does not call a registry on an untrusted implementation verified', () => {
    const description = describeRegistryContract({
      address: OTHER,
      rootAddress: ROOT,
      isUntrusted: true,
      isVerified: true,
    })

    expect(description).toMatchObject({
      type: 'Untrusted ENS V2 permissioned registry',
      isVerified: false,
    })
  })

  it('withholds the verified label until the implementation check resolves', () => {
    const description = describeRegistryContract({
      address: OTHER,
      rootAddress: ROOT,
      isUntrusted: undefined,
      isVerified: undefined,
    })

    expect(description).toMatchObject({
      type: 'ENS V2 permissioned registry',
      isVerified: false,
    })
  })

  it.each<[string, boolean | undefined]>([
    ['the factory does not vouch for it', false],
    ['the verification is pending or failed', undefined],
  ])(
    'does not call a registry verified when %s, even if it is not untrusted',
    (_, isVerified) => {
      expect(
        describeRegistryContract({
          address: OTHER,
          rootAddress: ROOT,
          isUntrusted: false,
          isVerified,
        }),
      ).toMatchObject({
        type: 'ENS V2 permissioned registry',
        isVerified: false,
      })
    },
  )
})
