/**
 * Create Subname Helpers
 *
 * Pure functions for preparing createSubname transactions.
 */

import type { CustomTransactionIntent } from '@ens-apps/transaction-manager'
import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import type { Role } from '@ensdomains/ensjs/utils/v2'
import { createSubnameWriteParameters } from '@ensdomains/ensjs/wallet/v2'
import {
  registrySetRecordSnippet,
  registrySetSubnodeRecordSnippet,
} from '@ensdomains/ensjs-abi/registry'
import {
  nameWrapperSetRecordSnippet,
  nameWrapperSetSubnodeRecordSnippet,
} from '@ensdomains/ensjs-abi/v1/nameWrapper'
import { publicResolverClearRecordsSnippet } from '@ensdomains/ensjs-abi/v1/publicResolver'
import { match, P } from 'ts-pattern'
import {
  type Address,
  concatHex,
  encodeFunctionData,
  type Hex,
  isAddressEqual,
  keccak256,
  labelhash,
  namehash,
  type WalletClient,
  zeroAddress,
} from 'viem'
import type { SubnameLabelStatus } from '@/features/profile/hooks/useSubnames'
import {
  toEoaBatchIntent,
  toEoaIntent,
} from '@/features/transaction-manager/helpers/intents'
import type { Transaction } from '@/features/transaction-manager/types'
import type {
  V1ParentState,
  V1TransferSubject,
} from '@/features/transfer/types'
import type { V1NameState } from '@/features/transfer/v1/getV1NameState'
import type { V1WrapperAccess } from '@/features/transfer/v1/getV1WrapperAccess'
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
/**
 * The legacy app's default for a new V1 subname: the V1 PublicResolver, which
 * lets whoever holds the node set its records.
 */
const V1_SUBNAME_RESOLVER = getChainContractAddress({
  chain: ensChain,
  contract: 'ensPublicResolver',
})

/**
 * Default role bitmap granted to the subname owner on creation.
 *
 * Each role occupies one nibble in the EnhancedAccessControl bitmap, so a value
 * of all `1`s grants every role to the owner. This ensures freshly created
 * subnames have all roles enabled by default, rather than being created with no
 * roles attached (an empty `0n` bitmap).
 *
 * ensjs uses the same `0x1111…` value internally for `deploySubregistry` and
 * `deployVerifiableProxy`, but keeps it as a module-private const (it is not
 * exported from `@ensdomains/ensjs`), so we redeclare the literal here.
 */
export const DEFAULT_ROLE_BITMAP = BigInt(
  '0x1111111111111111111111111111111111111111111111111111111111111111',
)

/** Where a new subname goes: the parent's V2 subregistry, or V1. */
export type CreateSubnameTarget =
  | { readonly protocol: 'ENSv2'; readonly registryAddress: Address }
  | { readonly protocol: 'ENSv1'; readonly isWrapped: boolean }

/** A target ready to write. V2 also needs the parent's resolver, read at submit. */
export type CreateSubnameWrite =
  | (Extract<CreateSubnameTarget, { protocol: 'ENSv2' }> & {
      readonly resolverAddress: Address
    })
  | Extract<CreateSubnameTarget, { protocol: 'ENSv1' }>

export interface PrepareCreateSubnameParams {
  readonly write: CreateSubnameWrite
  /** The parent name, normalised */
  readonly parentName: string
  /** The label of the subname to create */
  readonly label: string
  /** The owner address of the new subname */
  readonly owner: Address
  readonly walletClient: WalletClient
  readonly chainId: number
  /** V2 only: expiration timestamp in seconds */
  readonly expires?: bigint
  /** V1: send the calls as one atomic EIP-5792 bundle. */
  readonly canBatchAtomically: boolean
}

/**
 * A call of a create. The V1 PublicResolver keeps a node's records across
 * owners, so V1 makes the node, clears them, and only then sets resolver and owner.
 */
type CreateSubnameCall = 'create' | 'clear-records' | 'set-record'

/** The calls of a create, in order. */
const planCreateSubname = (
  write: CreateSubnameWrite,
): readonly CreateSubnameCall[] =>
  write.protocol === 'ENSv2'
    ? ['create']
    : ['create', 'clear-records', 'set-record']

/**
 * The calls grouped by transaction: all in one atomic EIP-5792 bundle when the
 * wallet can run one, else one transaction each.
 */
const groupCreateSubnameCalls = (
  calls: readonly CreateSubnameCall[],
  canBatchAtomically: boolean,
): readonly (readonly CreateSubnameCall[])[] =>
  canBatchAtomically && calls.length > 1 ? [calls] : calls.map((call) => [call])

const CALL_TITLES = {
  create: 'Create subname',
  'clear-records': 'Clear old records',
  'set-record': 'Set resolver and owner',
} as const satisfies Record<CreateSubnameCall, string>

/** How the modal names a transaction, and the facts the user commits to with it. */
const describeCreateSubnameTransaction = (
  calls: readonly CreateSubnameCall[],
  { subname, owner }: { readonly subname: string; readonly owner: Address },
): Pick<Transaction, 'title' | 'transactionName' | 'details'> => {
  const [first] = calls
  const title =
    calls.length === 1 && first ? CALL_TITLES[first] : CALL_TITLES.create
  const details = calls.flatMap(
    (call): NonNullable<Transaction['details']> =>
      match(call)
        .with('create', () => [])
        .with('clear-records', () => [
          {
            label: 'Records',
            value: 'Records an earlier owner left on the Public Resolver',
          },
        ])
        .with('set-record', () => [
          { label: 'Resolver', value: 'Public Resolver' },
          { label: 'Owner', value: owner },
        ])
        .exhaustive(),
  )
  return {
    title,
    transactionName:
      calls.length === 1 ? `${title}: ${subname}` : `Create ${subname}`,
    ...(details.length > 0 && { details }),
  }
}

/**
 * The transactions of a create, as the modal lists them. Before the write is
 * settled it lists the one call a create starts with.
 */
export const getCreateSubnameTransactions = (
  write: CreateSubnameWrite | undefined,
  {
    isBundled,
    subname,
    owner,
  }: {
    readonly isBundled: boolean
    readonly subname: string
    readonly owner: Address
  },
): readonly Pick<Transaction, 'title' | 'transactionName' | 'details'>[] =>
  (write
    ? groupCreateSubnameCalls(planCreateSubname(write), isBundled)
    : [['create'] as const]
  ).map((calls) => describeCreateSubnameTransaction(calls, { subname, owner }))

type CreateV2Write = Extract<CreateSubnameWrite, { protocol: 'ENSv2' }>

const prepareCreateV2Transaction = ({
  write: { registryAddress, resolverAddress },
  label,
  owner,
  walletClient,
  chainId,
  expires,
}: Omit<PrepareCreateSubnameParams, 'write'> & {
  readonly write: CreateV2Write
}): CustomTransactionIntent => {
  const writeParams = createSubnameWriteParameters(
    walletClient as Parameters<typeof createSubnameWriteParameters>[0],
    {
      registryAddress,
      label,
      owner,
      subregistryAddress: zeroAddress,
      resolverAddress,
      roleBitmap: DEFAULT_ROLE_BITMAP,
      expires,
    },
  )
  return toEoaIntent(walletClient, {
    to: writeParams.address,
    data: encodeFunctionData({
      abi: writeParams.abi,
      functionName: writeParams.functionName,
      args: writeParams.args,
    } as Parameters<typeof encodeFunctionData>[0]),
    chainId,
  })
}

/**
 * The V1 write behind a call. The node is created owned by `account` with no
 * resolver, no fuses and no expiry; `set-record` then points it at the
 * PublicResolver and hands it to `owner`, as `account` still holds it.
 */
const prepareCreateV1Call = (
  call: CreateSubnameCall,
  {
    isWrapped,
    parentName,
    label,
    owner,
    account,
    walletClient,
    chainId,
  }: Pick<
    PrepareCreateSubnameParams,
    'parentName' | 'label' | 'owner' | 'walletClient' | 'chainId'
  > & { readonly isWrapped: boolean; readonly account: Address },
): CustomTransactionIntent => {
  const parentNode = namehash(parentName)
  const node = keccak256(concatHex([parentNode, labelhash(label)]))
  const send = (to: Address, data: Hex) =>
    toEoaIntent(walletClient, { to, data, chainId })

  return match({ call, isWrapped })
    .with({ call: 'create', isWrapped: true }, () =>
      send(
        NAME_WRAPPER,
        encodeFunctionData({
          abi: nameWrapperSetSubnodeRecordSnippet,
          functionName: 'setSubnodeRecord',
          args: [parentNode, label, account, zeroAddress, 0n, 0, 0n],
        }),
      ),
    )
    .with({ call: 'create', isWrapped: false }, () =>
      send(
        LEGACY_REGISTRY,
        encodeFunctionData({
          abi: registrySetSubnodeRecordSnippet,
          functionName: 'setSubnodeRecord',
          args: [parentNode, labelhash(label), account, zeroAddress, 0n],
        }),
      ),
    )
    .with({ call: 'clear-records' }, () =>
      send(
        V1_SUBNAME_RESOLVER,
        encodeFunctionData({
          abi: publicResolverClearRecordsSnippet,
          functionName: 'clearRecords',
          args: [node],
        }),
      ),
    )
    .with({ call: 'set-record', isWrapped: true }, () =>
      send(
        NAME_WRAPPER,
        encodeFunctionData({
          abi: nameWrapperSetRecordSnippet,
          functionName: 'setRecord',
          args: [node, owner, V1_SUBNAME_RESOLVER, 0n],
        }),
      ),
    )
    .with({ call: 'set-record', isWrapped: false }, () =>
      send(
        LEGACY_REGISTRY,
        encodeFunctionData({
          abi: registrySetRecordSnippet,
          functionName: 'setRecord',
          args: [node, owner, V1_SUBNAME_RESOLVER, 0n],
        }),
      ),
    )
    .exhaustive()
}

/**
 * The create's transactions in order, shared by the gas estimate and the send:
 * the {@link planCreateSubname} calls grouped by {@link groupCreateSubnameCalls}.
 *
 * V2: `createSubnameWriteParameters` defaults a missing `expires` to
 * `Date.now() + 1 year` at encode time, so a caller that wants the estimate to
 * stay byte-identical to the submitted call MUST pass a concrete, frozen
 * `expires` and reuse that same value in the actual `createSubname` call.
 *
 * V1: throws when the wallet client has no account.
 */
export const prepareCreateSubnameTransactions = (
  params: PrepareCreateSubnameParams,
): readonly CustomTransactionIntent[] => {
  const { write, walletClient, canBatchAtomically } = params
  if (write.protocol === 'ENSv2')
    return [prepareCreateV2Transaction({ ...params, write })]

  const account = walletClient.account?.address
  if (!account) throw new Error('No account connected')
  return groupCreateSubnameCalls(
    planCreateSubname(write),
    canBatchAtomically,
  ).map((calls) => {
    const intents = calls.map((call) =>
      prepareCreateV1Call(call, {
        ...params,
        isWrapped: write.isWrapped,
        account,
      }),
    )
    const [only, ...rest] = intents
    return only && rest.length === 0 ? only : toEoaBatchIntent(intents)
  })
}

/** Why a subname can or can't be created under a V1 name. */
export type V1SubnameCreateGate =
  | {
      readonly reason: 'ok'
      readonly target: Extract<CreateSubnameTarget, { protocol: 'ENSv1' }>
    }
  /** `.eth` 2LD in grace: the wrapper refuses edits and the registrar has lapsed it. */
  | { readonly reason: 'grace' }
  /** Lapsed past grace, or an emancipated wrapped name the wrapper has cleared. */
  | { readonly reason: 'unowned' }
  /** A wrapped parent that burned CANNOT_CREATE_SUBDOMAIN. */
  | { readonly reason: 'burned-fuse' }
  | { readonly reason: 'not-holder' }

/** The name's own registry slot, as the parent of the subname it creates. */
const toV1ParentState = (subject: V1TransferSubject): V1ParentState =>
  match(subject)
    .with({ kind: 'v1-wrapped' }, ({ owner, fuses }) => ({
      owner,
      registrant: null,
      isWrapped: true,
      cannotCreateSubdomain: fuses.cannotCreateSubdomain,
    }))
    // `setSubnodeRecord` needs the registry owner, not the 721 registrant.
    .with({ kind: 'v1-registrar' }, ({ registrant, controller }) => ({
      owner: controller,
      registrant,
      isWrapped: false,
      cannotCreateSubdomain: false,
    }))
    .with({ kind: 'v1-registry' }, ({ owner }) => ({
      owner,
      registrant: null,
      isWrapped: false,
      cannotCreateSubdomain: false,
    }))
    .exhaustive()

/** A V1 name as the parent of its subnames, or why nobody can act as it. */
export type V1SubnameParentGate =
  | { readonly reason: 'ok'; readonly parent: V1ParentState }
  | Extract<
      V1SubnameCreateGate,
      { reason: 'grace' } | { reason: 'unowned' } | { reason: 'not-holder' }
    >

const toHeldParent = ({
  subject,
  registration,
  isRewrappable,
}: V1NameState): Exclude<V1SubnameParentGate, { reason: 'not-holder' }> =>
  match({ subject, registration })
    .with({ registration: 'gracePeriod' }, () => ({ reason: 'grace' }) as const)
    .with(
      { registration: 'expired' },
      { subject: null },
      () => ({ reason: 'unowned' }) as const,
    )
    .with(
      { subject: P.nonNullable },
      ({ subject }) =>
        ({
          reason: 'ok',
          parent: { ...toV1ParentState(subject), isRewrappable },
        }) as const,
    )
    .exhaustive()

const isParentHolder = (parent: V1ParentState, account: Address) =>
  parent.owner !== null && isAddressEqual(parent.owner, account)

/** Whether `account` holds a V1 name the way its subnames' writes need. */
export const getV1SubnameParentGate = (
  state: V1NameState,
  account: Address,
): V1SubnameParentGate => {
  const held = toHeldParent(state)
  if (held.reason !== 'ok' || isParentHolder(held.parent, account)) return held
  return { reason: 'not-holder' }
}

/**
 * Whether `account` can create a subname under a V1 name. With no account the
 * holder check is left to the form, which asks for a wallet first. The
 * wrapper's `setSubnodeRecord` takes the holder's operators too.
 */
export const getV1SubnameCreateGate = (
  state: V1NameState,
  account: Address | undefined,
  wrapperAccess?: V1WrapperAccess,
): V1SubnameCreateGate => {
  const held = toHeldParent(state)
  if (held.reason !== 'ok') return held
  if (!canParentReissueV1Subname(held.parent)) {
    return { reason: 'burned-fuse' }
  }
  if (
    account &&
    !(held.parent.isWrapped && wrapperAccess?.canModifyName) &&
    !isParentHolder(held.parent, account)
  ) {
    return { reason: 'not-holder' }
  }
  return {
    reason: 'ok',
    target: { protocol: 'ENSv1', isWrapped: held.parent.isWrapped },
  }
}

/** The root roles `register` checks on a V2 subregistry, one per label state. */
export type RegistrarAccess = {
  readonly canRegister: boolean
  readonly canRegisterReserved: boolean
}

export const getRegistrarAccess = (
  rootRoles: readonly Role[],
): RegistrarAccess => ({
  canRegister: rootRoles.includes('ROLE_REGISTRAR'),
  canRegisterReserved: rootRoles.includes('ROLE_REGISTER_RESERVED'),
})

/** The root role `register` would demand for a label in `status` that `access` lacks, or null. */
export const getMissingRegistrarRole = (
  access: RegistrarAccess,
  status: SubnameLabelStatus,
): 'ROLE_REGISTRAR' | 'ROLE_REGISTER_RESERVED' | null =>
  match(status)
    .with('available', () => (access.canRegister ? null : 'ROLE_REGISTRAR'))
    .with('reserved', () =>
      access.canRegisterReserved ? null : 'ROLE_REGISTER_RESERVED',
    )
    // A taken label is refused before any role is asked about.
    .with('registered', () => null)
    .exhaustive()
