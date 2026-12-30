import type { CustomTransactionIntent } from '@ens-apps/transaction-manager'
import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import {
  registrySetRecordSnippet,
  registrySetSubnodeRecordSnippet,
} from '@ensdomains/ensjs-abi/registry'
import {
  nameWrapperSetRecordSnippet,
  nameWrapperSetSubnodeRecordSnippet,
} from '@ensdomains/ensjs-abi/v1/nameWrapper'
import { publicResolverClearRecordsSnippet } from '@ensdomains/ensjs-abi/v1/publicResolver'
import { userRegistryRegisterSnippet } from '@ensdomains/ensjs-abi/v2/userRegistry'
import {
  type Address,
  decodeFunctionData,
  getAddress,
  isAddressEqual,
  labelhash,
  namehash,
  zeroAddress,
} from 'viem'
import { sepolia } from 'viem/chains'
import { describe, expect, it } from 'vitest'
import type { V1TransferSubject } from '@/features/transfer/types'
import type { V1NameState } from '@/features/transfer/v1/getV1NameState'
import { ensChain } from '@/lib/wagmi'
import {
  type CreateSubnameWrite,
  DEFAULT_ROLE_BITMAP,
  getCreateSubnameTransactions,
  getV1SubnameCreateGate,
  prepareCreateSubnameTransactions,
} from './create-subname.helpers'

const OWNER: Address = '0x7Bc153b2a4C8a2f3428bd0da77a901b81c6dD809'
const OTHER: Address = '0x1234567890123456789012345678901234567890'
const NEW_OWNER: Address = getAddress(
  '0x00000000000000000000000000000000000000aa',
)
const REGISTRY: Address = '0x666b3d735e366bb8755b65cb5bf7a14c7f41eb23'
const RESOLVER: Address = '0x2245606Dd6B3ae61205fCf8c843E200CC2f1123d'
const EXPIRES = 1_900_000_000n

// biome-ignore lint/suspicious/noExplicitAny: minimal wallet client mock
const walletClient = { account: { address: OWNER }, chain: sepolia } as any

const eoaCall = ({ request }: CustomTransactionIntent) => {
  if (request.type !== 'eoa' || !request.data) {
    throw new Error('expected an EOA call')
  }
  return { to: request.to, data: request.data }
}

const contract = (name: 'ensLegacyRegistry' | 'ensNameWrapper') =>
  getChainContractAddress({ chain: ensChain, contract: name })
const V1_PUBLIC_RESOLVER = getChainContractAddress({
  chain: ensChain,
  contract: 'ensPublicResolver',
})

const prepare = (
  write: CreateSubnameWrite,
  overrides: { canBatchAtomically?: boolean } = {},
) =>
  prepareCreateSubnameTransactions({
    write,
    parentName: 'parent.eth',
    label: 'sub',
    owner: NEW_OWNER,
    walletClient,
    chainId: ensChain.id,
    expires: EXPIRES,
    canBatchAtomically: false,
    ...overrides,
  })

describe('prepareCreateSubnameTransactions (V2)', () => {
  const v2 = (canBatchAtomically = false) =>
    prepare(
      {
        protocol: 'ENSv2',
        registryAddress: REGISTRY,
        resolverAddress: RESOLVER,
      },
      { canBatchAtomically },
    )

  // Also the regression for WEB-448: the bitmap must grant every role, never 0n.
  it('registers the label on the subregistry with every role', () => {
    const [intent] = v2()
    if (!intent) throw new Error('expected a transaction')
    const { to, data } = eoaCall(intent)
    const { args } = decodeFunctionData({
      abi: userRegistryRegisterSnippet,
      data,
    })

    expect(isAddressEqual(to, REGISTRY)).toBe(true)
    // args: [label, owner, registry, resolver, roleBitmap, expiry]
    expect(args).toEqual([
      'sub',
      NEW_OWNER,
      zeroAddress,
      RESOLVER,
      DEFAULT_ROLE_BITMAP,
      EXPIRES,
    ])
  })

  it('stays one plain call on a wallet that can bundle', () => {
    const intents = v2(true)

    expect(intents).toHaveLength(1)
    expect(intents[0]?.request.type).toBe('eoa')
  })
})

describe('prepareCreateSubnameTransactions (V1)', () => {
  const NODE = namehash('sub.parent.eth')
  const PARENT = namehash('parent.eth')

  // The resolver is never set by the create itself: the old records must be
  // cleared first, while the sender still holds the node.
  it('creates an unwrapped parent’s subname held by the sender with no resolver, clears its records, then sets resolver and owner', () => {
    const [create, clear, setRecord, ...rest] = prepare({
      protocol: 'ENSv1',
      isWrapped: false,
    }).map(eoaCall)
    if (!create || !clear || !setRecord) throw new Error('expected 3 calls')

    expect(rest).toEqual([])
    expect(isAddressEqual(create.to, contract('ensLegacyRegistry'))).toBe(true)
    expect(
      decodeFunctionData({
        abi: registrySetSubnodeRecordSnippet,
        data: create.data,
      }),
    ).toEqual({
      functionName: 'setSubnodeRecord',
      args: [PARENT, labelhash('sub'), OWNER, zeroAddress, 0n],
    })
    expect(isAddressEqual(clear.to, V1_PUBLIC_RESOLVER)).toBe(true)
    expect(
      decodeFunctionData({
        abi: publicResolverClearRecordsSnippet,
        data: clear.data,
      }),
    ).toEqual({ functionName: 'clearRecords', args: [NODE] })
    expect(isAddressEqual(setRecord.to, contract('ensLegacyRegistry'))).toBe(
      true,
    )
    expect(
      decodeFunctionData({
        abi: registrySetRecordSnippet,
        data: setRecord.data,
      }),
    ).toEqual({
      functionName: 'setRecord',
      args: [NODE, NEW_OWNER, V1_PUBLIC_RESOLVER, 0n],
    })
  })

  it('does the same through the NameWrapper for a wrapped parent', () => {
    const [create, clear, setRecord, ...rest] = prepare({
      protocol: 'ENSv1',
      isWrapped: true,
    }).map(eoaCall)
    if (!create || !clear || !setRecord) throw new Error('expected 3 calls')

    expect(rest).toEqual([])
    expect(isAddressEqual(create.to, contract('ensNameWrapper'))).toBe(true)
    expect(
      decodeFunctionData({
        abi: nameWrapperSetSubnodeRecordSnippet,
        data: create.data,
      }).args,
    ).toEqual([PARENT, 'sub', OWNER, zeroAddress, 0n, 0, 0n])
    expect(isAddressEqual(clear.to, V1_PUBLIC_RESOLVER)).toBe(true)
    expect(
      decodeFunctionData({
        abi: publicResolverClearRecordsSnippet,
        data: clear.data,
      }).args,
    ).toEqual([NODE])
    expect(isAddressEqual(setRecord.to, contract('ensNameWrapper'))).toBe(true)
    expect(
      decodeFunctionData({
        abi: nameWrapperSetRecordSnippet,
        data: setRecord.data,
      }).args,
    ).toEqual([NODE, NEW_OWNER, V1_PUBLIC_RESOLVER, 0n])
  })

  it.each([false, true])(
    'sends the same three calls as one bundle on a wallet that can (wrapped: %s)',
    (isWrapped) => {
      const write = { protocol: 'ENSv1', isWrapped } as const
      const separate = prepare(write).map(eoaCall)
      const [bundle, ...rest] = prepare(write, { canBatchAtomically: true })

      expect(rest).toEqual([])
      if (bundle?.request.type !== 'eoa-batch') {
        throw new Error('expected a bundle')
      }
      expect(isAddressEqual(bundle.request.from, OWNER)).toBe(true)
      expect(
        bundle.request.calls.map(({ to, data, value }) => ({
          to,
          data,
          value,
        })),
      ).toEqual(separate.map(({ to, data }) => ({ to, data, value: 0n })))
    },
  )
})

describe('getCreateSubnameTransactions', () => {
  const list = (write: CreateSubnameWrite | undefined, isBundled: boolean) =>
    getCreateSubnameTransactions(write, {
      isBundled,
      subname: 'sub.parent.eth',
      owner: NEW_OWNER,
    })
  const v1 = { protocol: 'ENSv1', isWrapped: false } as const

  it.each([
    ['a V1 create on a wallet that cannot bundle', v1, false, 3],
    ['a V1 create on a wallet that can', v1, true, 1],
    [
      'a V2 create',
      {
        protocol: 'ENSv2',
        registryAddress: REGISTRY,
        resolverAddress: RESOLVER,
      },
      true,
      1,
    ],
    ['a create whose write is not settled yet', undefined, false, 1],
  ] as const)('lists %s as %i transaction(s)', (_, write, isBundled, count) => {
    expect(list(write, isBundled)).toHaveLength(count)
  })

  // What the modal shows is what the calldata sends: the clear and the
  // resolver/owner are named on the review, in the bundle and apart.
  it.each([true, false])(
    'names the record clear, the resolver and the new owner (bundled: %s)',
    (isBundled) => {
      const details = list(v1, isBundled).flatMap((tx) => tx.details ?? [])

      expect(details).toEqual([
        expect.objectContaining({ label: 'Records' }),
        { label: 'Resolver', value: 'Public Resolver' },
        { label: 'Owner', value: NEW_OWNER },
      ])
    },
  )
})

describe('getV1SubnameCreateGate', () => {
  const wrapped = (
    overrides: { owner?: Address; cannotCreateSubdomain?: boolean } = {},
  ): V1TransferSubject => ({
    kind: 'v1-wrapped',
    owner: overrides.owner ?? OWNER,
    fuses: {
      cannotTransfer: false,
      cannotSetResolver: false,
      cannotUnwrap: false,
      cannotCreateSubdomain: overrides.cannotCreateSubdomain ?? false,
      parentCannotControl: false,
    },
    expiry: null,
  })
  const state = (overrides: Partial<V1NameState>): V1NameState => ({
    subject: { kind: 'v1-registry', owner: OWNER },
    registration: null,
    resolverAddress: null,
    parent: null,
    ancestorRegistration: null,
    ...overrides,
  })

  it('lets the registry owner of an unwrapped name create', () => {
    expect(getV1SubnameCreateGate(state({}), OWNER)).toEqual({
      reason: 'ok',
      target: { protocol: 'ENSv1', isWrapped: false },
    })
  })

  it('lets the wrapper owner of a wrapped name create through the wrapper', () => {
    expect(
      getV1SubnameCreateGate(state({ subject: wrapped() }), OWNER),
    ).toEqual({ reason: 'ok', target: { protocol: 'ENSv1', isWrapped: true } })
  })

  // setSubnodeRecord on the registry needs the registry owner (controller),
  // not the 721 registrant of an unwrapped .eth 2LD.
  it('asks the controller of an unwrapped .eth 2LD, not the registrant', () => {
    const registrar = state({
      subject: { kind: 'v1-registrar', registrant: OTHER, controller: OWNER },
      registration: 'active',
    })

    expect(getV1SubnameCreateGate(registrar, OWNER).reason).toBe('ok')
    expect(getV1SubnameCreateGate(registrar, OTHER).reason).toBe('not-holder')
  })

  it('refuses a .eth 2LD in its grace period', () => {
    expect(
      getV1SubnameCreateGate(
        state({ subject: null, registration: 'gracePeriod' }),
        OWNER,
      ).reason,
    ).toBe('grace')
  })

  it('reports nobody holds a lapsed name or a cleared emancipated one', () => {
    expect(
      getV1SubnameCreateGate(
        state({ subject: null, registration: 'expired' }),
        OWNER,
      ).reason,
    ).toBe('unowned')
    expect(getV1SubnameCreateGate(state({ subject: null }), OWNER).reason).toBe(
      'unowned',
    )
  })

  it('refuses a wrapped name that burned CANNOT_CREATE_SUBDOMAIN', () => {
    expect(
      getV1SubnameCreateGate(
        state({ subject: wrapped({ cannotCreateSubdomain: true }) }),
        OWNER,
      ).reason,
    ).toBe('burned-fuse')
  })

  it('refuses a wallet that does not hold the name', () => {
    expect(getV1SubnameCreateGate(state({}), OTHER).reason).toBe('not-holder')
    expect(
      getV1SubnameCreateGate(state({ subject: wrapped() }), OTHER).reason,
    ).toBe('not-holder')
  })

  it('leaves the holder check to the form when no wallet is connected', () => {
    expect(getV1SubnameCreateGate(state({}), undefined).reason).toBe('ok')
  })

  // The wrapper's `setSubnodeRecord` is `onlyTokenOwner`; the registry's checks
  // its own approvals.
  it.each([
    ['a wrapped name', wrapped(), 'ok'],
    [
      'a registry name',
      { kind: 'v1-registry', owner: OWNER } as const,
      'not-holder',
    ],
  ] as const)(
    'on %s, answers the holder’s NameWrapper operator: %s',
    (_, subject, reason) => {
      expect(
        getV1SubnameCreateGate(state({ subject }), OTHER, {
          canModifyName: true,
          canModifyParent: false,
        }).reason,
      ).toBe(reason)
    },
  )
})
