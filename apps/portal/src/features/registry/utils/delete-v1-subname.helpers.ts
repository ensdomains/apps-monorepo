/**
 * Delete V1 Subname Helpers
 *
 * Pure rules and intents for deleting a V1 subname the way the legacy app does:
 * its owner is set to zero, by its parent's holder from the parent's side, or by
 * its own holder on its own node, in the registry or through the NameWrapper.
 */

import type { CustomTransactionIntent } from '@ens-apps/transaction-manager'
import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import {
  registrySetOwnerSnippet,
  registrySetRecordSnippet,
  registrySetSubnodeRecordSnippet,
} from '@ensdomains/ensjs-abi/registry'
import { baseRegistrarSafeTransferFromWithDataSnippet } from '@ensdomains/ensjs-abi/v1/baseRegistrar'
import {
  nameWrapperSetRecordSnippet,
  nameWrapperSetSubnodeOwnerSnippet,
  nameWrapperSetSubnodeRecordSnippet,
  nameWrapperUnwrapEth2ldSnippet,
} from '@ensdomains/ensjs-abi/v1/nameWrapper'
import { match, P } from 'ts-pattern'
import {
  type Address,
  concatHex,
  encodeAbiParameters,
  encodeFunctionData,
  type Hex,
  labelhash as hashLabel,
  isAddressEqual,
  keccak256,
  namehash,
  type WalletClient,
  zeroAddress,
} from 'viem'
import { mainnet, sepolia } from 'viem/chains'
import type { V1SubnameWrapping } from '@/features/profile/hooks/useSubnames'
import { toEoaIntent } from '@/features/transaction-manager/helpers/intents'
import type { V1ParentState } from '@/features/transfer/types'
import { canParentReissueV1Subname } from '@/features/transfer/v1/rules'
import { ensChain } from '@/lib/wagmi'

const LEGACY_REGISTRY = getChainContractAddress({
  chain: ensChain,
  contract: 'ensLegacyRegistry',
})
const NAME_WRAPPER = getChainContractAddress({
  chain: ensChain,
  contract: 'ensNameWrapper',
})
const BASE_REGISTRAR = getChainContractAddress({
  chain: ensChain,
  contract: 'ensBaseRegistrarImplementation',
})
// The V1 registry's `old()`: it reads a record it never took over from here.
const OLD_REGISTRIES: Partial<Record<number, Address>> = {
  [mainnet.id]: '0x314159265dD8dbb310642f98f50C066173C1259b',
  [sepolia.id]: '0x94f523b8261B815b87EFfCf4d18E6aBeF18d6e4b',
}

export type V1SubnameDeleteChild = {
  /** The label, when known: the NameWrapper takes the label, not its hash. */
  readonly labelName: string | null
  readonly wrapping: V1SubnameWrapping | null
  /** Nullish when the indexer did not count them. */
  readonly subnameCount: number | null | undefined
  /** Who holds the subname itself: its registry owner, or its NameWrapper owner. */
  readonly holder: Address | null
  /** Its record is only in the 2017 registry, so the V1 registry refuses writes to it. */
  readonly isInOldRegistry: boolean
}

/**
 * The writes a delete takes. From the parent's side an unwrapped subname under
 * a wrapped parent is wrapped to the caller first: the NameWrapper can only
 * zero a name it holds. With no label to wrap it by, the parent is unwrapped,
 * the subname zeroed in the registry by its labelhash, and the parent wrapped
 * back. Its own holder zeroes it on its own node instead.
 */
export type V1SubnameDeleteTarget =
  | 'registry'
  | 'wrapper'
  | 'wrap-then-delete'
  | 'unwrap-parent-then-delete'
  | 'registry-as-holder'
  | 'wrapper-as-holder'
  | 'old-registry-as-holder'

export type V1SubnameDeleteGate =
  | { readonly reason: 'ok'; readonly target: V1SubnameDeleteTarget }
  /** Its own subnames would keep resolving with no parent, so like the legacy app it is refused. */
  | { readonly reason: 'has-subnames' }
  | { readonly reason: 'unknown' }
  /** PARENT_CANNOT_CONTROL burned: only its owner can delete it. */
  | { readonly reason: 'emancipated' }
  /** A wrapped subname under an unwrapped parent; zeroing it in the registry would strand its wrapper token. */
  | { readonly reason: 'wrapper-mismatch' }
  | { readonly reason: 'unknown-label' }
  /** The wrap step re-issues the label, which CANNOT_CREATE_SUBDOMAIN forbids. */
  | { readonly reason: 'burned-fuse' }
  /** CANNOT_UNWRAP burned: the NameWrapper won't let its holder zero it. */
  | { readonly reason: 'locked' }

/** Whether the holder of `parent` can delete `child`, and with which writes. */
export const getV1SubnameDeleteGate = (
  parent: V1ParentState,
  { labelName, wrapping, subnameCount }: V1SubnameDeleteChild,
): V1SubnameDeleteGate =>
  match({ parent, wrapping, subnameCount, labelName })
    .with(
      { subnameCount: P.nullish },
      { wrapping: P.nullish },
      () => ({ reason: 'unknown' }) as const,
    )
    .with(
      { subnameCount: P.number.gt(0) },
      () => ({ reason: 'has-subnames' }) as const,
    )
    .with(
      { wrapping: { isWrapped: true, parentCannotControl: true } },
      () => ({ reason: 'emancipated' }) as const,
    )
    .with(
      { parent: { isWrapped: false }, wrapping: { isWrapped: true } },
      () => ({ reason: 'wrapper-mismatch' }) as const,
    )
    .with(
      { parent: { isWrapped: false } },
      () => ({ reason: 'ok', target: 'registry' }) as const,
    )
    .with(
      {
        labelName: null,
        parent: { isRewrappable: true },
        wrapping: { isWrapped: false },
      },
      () => ({ reason: 'ok', target: 'unwrap-parent-then-delete' }) as const,
    )
    .with({ labelName: null }, () => ({ reason: 'unknown-label' }) as const)
    .with(
      { wrapping: { isWrapped: true } },
      () => ({ reason: 'ok', target: 'wrapper' }) as const,
    )
    // Wrapping re-issues the label, which `_checkCanCallSetSubnodeOwner` refuses
    // once the parent burned CANNOT_CREATE_SUBDOMAIN.
    .when(
      () => !canParentReissueV1Subname(parent),
      () => ({ reason: 'burned-fuse' }) as const,
    )
    .otherwise(() => ({ reason: 'ok', target: 'wrap-then-delete' }) as const)

/** Whether the subname's own holder can zero it on its own node. */
const getV1SubnameHolderDeleteGate = ({
  wrapping,
  subnameCount,
  isInOldRegistry,
}: V1SubnameDeleteChild): V1SubnameDeleteGate =>
  match({ wrapping, subnameCount, isInOldRegistry })
    .with(
      { subnameCount: P.nullish },
      { wrapping: P.nullish },
      () => ({ reason: 'unknown' }) as const,
    )
    .with(
      { subnameCount: P.number.gt(0) },
      () => ({ reason: 'has-subnames' }) as const,
    )
    .with(
      { isInOldRegistry: true, wrapping: { isWrapped: false } },
      () => ({ reason: 'ok', target: 'old-registry-as-holder' }) as const,
    )
    .with(
      { wrapping: { isWrapped: false } },
      () => ({ reason: 'ok', target: 'registry-as-holder' }) as const,
    )
    .with(
      { wrapping: { isLocked: true } },
      () => ({ reason: 'locked' }) as const,
    )
    .otherwise(() => ({ reason: 'ok', target: 'wrapper-as-holder' }) as const)

/**
 * How `account` can delete `child`: as the holder of its parent (`parent`,
 * null when `account` doesn't hold it), else as the subname's own holder.
 * Null when `account` is neither.
 */
export const getV1SubnameDeleteAccess = (
  parent: V1ParentState | null,
  child: V1SubnameDeleteChild,
  account: Address,
): V1SubnameDeleteGate | null => {
  const asParent = parent ? getV1SubnameDeleteGate(parent, child) : null
  const isHolder =
    child.holder !== null && isAddressEqual(child.holder, account)
  const asHolder = isHolder ? getV1SubnameHolderDeleteGate(child) : null
  // Its own holder zeroes it in one write, without unwrapping the parent.
  if (
    asParent?.reason === 'ok' &&
    asParent.target === 'unwrap-parent-then-delete' &&
    asHolder?.reason === 'ok'
  )
    return asHolder
  if (asParent?.reason === 'ok') return asParent
  return asHolder ?? asParent
}

export interface V1SubnameDelete {
  /** The full subname, as the indexer served it. */
  readonly subname: string
  readonly labelhash: Hex
  readonly labelName: string | null
  readonly target: V1SubnameDeleteTarget
}

export interface PrepareDeleteV1SubnameParams {
  readonly target: V1SubnameDeleteTarget
  /** The parent name, as the route validated it. */
  readonly parentName: string
  /** The row's labelhash as the indexer holds it, never a re-hashed display label. */
  readonly labelhash: Hex
  readonly labelName: string | null
  readonly walletClient: WalletClient
  readonly chainId: number
}

/**
 * The delete intents, in order: one write, the wrap then the delete, or the
 * parent's unwrap, the delete and the parent's re-wrap. Throws for a wrapper
 * target whose label does not hash to the row's labelhash.
 */
export const prepareDeleteV1SubnameTransactions = ({
  target,
  parentName,
  labelhash,
  labelName,
  walletClient,
  chainId,
}: PrepareDeleteV1SubnameParams): readonly CustomTransactionIntent[] => {
  const parentNode = namehash(parentName)
  // The row's own node, from its labelhash: never a re-hashed display label (WEB-1458).
  const node = keccak256(concatHex([parentNode, labelhash]))
  const wrapperLabel = () => {
    if (labelName === null || hashLabel(labelName) !== labelhash) {
      throw new Error('The NameWrapper needs the subname’s own label')
    }
    return labelName
  }
  const zeroThroughWrapper = () =>
    toEoaIntent(walletClient, {
      to: NAME_WRAPPER,
      data: encodeFunctionData({
        abi: nameWrapperSetSubnodeRecordSnippet,
        functionName: 'setSubnodeRecord',
        args: [parentNode, wrapperLabel(), zeroAddress, zeroAddress, 0n, 0, 0n],
      }),
      chainId,
    })

  const zeroInRegistry = () =>
    toEoaIntent(walletClient, {
      to: LEGACY_REGISTRY,
      data: encodeFunctionData({
        abi: registrySetSubnodeRecordSnippet,
        functionName: 'setSubnodeRecord',
        args: [parentNode, labelhash, zeroAddress, zeroAddress, 0n],
      }),
      chainId,
    })

  return match(target)
    .with('registry', () => [zeroInRegistry()])
    .with('wrapper', () => [zeroThroughWrapper()])
    .with('wrap-then-delete', () => {
      const account = walletClient.account?.address
      if (!account) throw new Error('No account connected')
      return [
        toEoaIntent(walletClient, {
          to: NAME_WRAPPER,
          data: encodeFunctionData({
            abi: nameWrapperSetSubnodeOwnerSnippet,
            functionName: 'setSubnodeOwner',
            args: [parentNode, wrapperLabel(), account, 0, 0n],
          }),
          chainId,
        }),
        zeroThroughWrapper(),
      ]
    })
    .with('unwrap-parent-then-delete', () => {
      const account = walletClient.account?.address
      if (!account) throw new Error('No account connected')
      // Unwrapped and wrapped back by the same label, so a wrong one fails
      // at the unwrap, before anything changes.
      const [parentLabel = ''] = parentName.split('.')
      const parentLabelhash = hashLabel(parentLabel)
      return [
        toEoaIntent(walletClient, {
          to: NAME_WRAPPER,
          data: encodeFunctionData({
            abi: nameWrapperUnwrapEth2ldSnippet,
            functionName: 'unwrapETH2LD',
            args: [parentLabelhash, account, account],
          }),
          chainId,
        }),
        zeroInRegistry(),
        // Sending the token to the NameWrapper wraps it with no approval. A
        // zero resolver leaves the name's resolver as it is.
        toEoaIntent(walletClient, {
          to: BASE_REGISTRAR,
          data: encodeFunctionData({
            abi: baseRegistrarSafeTransferFromWithDataSnippet,
            functionName: 'safeTransferFrom',
            args: [
              account,
              NAME_WRAPPER,
              BigInt(parentLabelhash),
              encodeAbiParameters(
                [
                  { name: 'label', type: 'string' },
                  { name: 'wrappedOwner', type: 'address' },
                  { name: 'ownerControlledFuses', type: 'uint16' },
                  { name: 'resolverAddress', type: 'address' },
                ],
                [parentLabel, account, 0, zeroAddress],
              ),
            ],
          }),
          chainId,
        }),
      ]
    })
    .with('registry-as-holder', () => [
      toEoaIntent(walletClient, {
        to: LEGACY_REGISTRY,
        data: encodeFunctionData({
          abi: registrySetRecordSnippet,
          functionName: 'setRecord',
          args: [node, zeroAddress, zeroAddress, 0n],
        }),
        chainId,
      }),
    ])
    .with('wrapper-as-holder', () => [
      toEoaIntent(walletClient, {
        to: NAME_WRAPPER,
        data: encodeFunctionData({
          abi: nameWrapperSetRecordSnippet,
          functionName: 'setRecord',
          args: [node, zeroAddress, zeroAddress, 0n],
        }),
        chainId,
      }),
    ])
    .with('old-registry-as-holder', () => {
      const oldRegistry = OLD_REGISTRIES[chainId]
      if (!oldRegistry) throw new Error('No 2017 registry on this chain')
      return [
        toEoaIntent(walletClient, {
          to: oldRegistry,
          data: encodeFunctionData({
            abi: registrySetOwnerSnippet,
            functionName: 'setOwner',
            args: [node, zeroAddress],
          }),
          chainId,
        }),
      ]
    })
    .exhaustive()
}
