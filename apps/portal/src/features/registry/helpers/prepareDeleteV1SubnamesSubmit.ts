import {
  type InferErrTypes,
  type InferOkTypes,
  ResultFn,
  TaggedError,
} from '@ens-apps/utils/neverthrow'
import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import {
  type GetOwnerErrorType as ensjsv1_GetOwnerErrorType,
  type GetWrapperDataErrorType as ensjsv1_GetWrapperDataErrorType,
  getOwner as ensjsv1_getOwner,
  getWrapperData as ensjsv1_getWrapperData,
} from '@ensdomains/ensjs/public/v1'
import { encodeLabelhash } from '@ensdomains/ensjs/utils'
import { err, fromPromise, ok, ResultAsync } from 'neverthrow'
import { type Address, isAddressEqual, namehash, parseAbi } from 'viem'
import { type ReadContractErrorType, readContract } from 'viem/actions'
import { getAction } from 'viem/utils'
import { getSubnamesCount } from '@/features/profile/hooks/useSubnames'
import type { V1ParentState } from '@/features/transfer/types'
import { getV1NameState } from '@/features/transfer/v1/getV1NameState'
import { ensChain } from '@/lib/wagmi'
import { safeGetClient } from '@/lib/wagmi/helpers'
import { getV1SubnameParentGate } from '../utils/create-subname.helpers'
import {
  getV1SubnameDeleteAccess,
  type V1SubnameDelete,
  type V1SubnameDeleteGate,
  type V1SubnameDeleteTarget,
} from '../utils/delete-v1-subname.helpers'

export type PrepareDeleteV1SubnameSubmitCause =
  | { readonly kind: 'already-deleted' }
  | {
      readonly kind: 'refused'
      readonly reason:
        | Exclude<V1SubnameDeleteGate['reason'], 'ok'>
        | 'not-holder'
    }
  /** The subname changed since the table loaded: a different write is needed now. */
  | { readonly kind: 'changed'; readonly target: V1SubnameDeleteTarget }
  | ensjsv1_GetOwnerErrorType
  | ensjsv1_GetWrapperDataErrorType
  | ReadContractErrorType
  | InferErrTypes<
      ReturnType<
        typeof safeGetClient | typeof getV1NameState | typeof getSubnamesCount
      >
    >

export class PrepareDeleteV1SubnameSubmitError extends TaggedError(
  'PrepareDeleteV1SubnameSubmitError',
)<{
  message: string
  cause: PrepareDeleteV1SubnameSubmitCause
}> {}

export interface PrepareDeleteV1SubnamesSubmitParams {
  readonly parentName: string
  readonly account: Address
  /** The queued deletes, each with the write the table chose from the indexer's view. */
  readonly deletes: readonly Pick<
    V1SubnameDelete,
    'labelhash' | 'labelName' | 'target'
  >[]
}

const LEGACY_REGISTRY = getChainContractAddress({
  chain: ensChain,
  contract: 'ensLegacyRegistry',
})
const registryRecordExistsSnippet = parseAbi([
  'function recordExists(bytes32 node) view returns (bool)',
])

const fail = (message: string) => (cause: PrepareDeleteV1SubnameSubmitCause) =>
  new PrepareDeleteV1SubnameSubmitError({ message, cause })
const refuse = (message: string, cause: PrepareDeleteV1SubnameSubmitCause) =>
  err(fail(message)(cause))

type Client = InferOkTypes<ReturnType<typeof safeGetClient>>

/**
 * One subname's re-check. `parent` is the parent as `account` holds it, null
 * when it doesn't: the subname's own holder can still delete it.
 */
const checkSubname = ResultFn(async function* (
  client: Client,
  parentName: string,
  parent: V1ParentState | null,
  account: Address,
  {
    labelhash,
    labelName,
    target,
  }: PrepareDeleteV1SubnamesSubmitParams['deletes'][number],
) {
  // Built from the row's labelhash, not its served name: a label written as
  // `[<hex>]` would otherwise hash to another node (WEB-1458).
  const subname = `${encodeLabelhash(labelhash)}.${parentName}`
  const shown = labelName ? `${labelName}.${parentName}` : subname

  const owner = yield* fromPromise(
    ensjsv1_getOwner(client, { name: subname }),
    (e) => e as ensjsv1_GetOwnerErrorType,
  ).mapErr(fail(`Could not check ${shown}`))
  if (!owner) {
    return refuse(`${shown} is already deleted.`, { kind: 'already-deleted' })
  }

  const wrapped =
    owner.ownershipLevel === 'nameWrapper'
      ? yield* fromPromise(
          ensjsv1_getWrapperData(client, { name: subname }),
          (e) => e as ensjsv1_GetWrapperDataErrorType,
        ).mapErr(fail(`Could not check ${shown}`))
      : null
  // Its own holder's write only: false when the V1 registry reads it through from the 2017 one.
  const hasRegistryRecord =
    owner.ownershipLevel === 'registry' && isAddressEqual(owner.owner, account)
      ? yield* fromPromise(
          getAction(
            client,
            readContract,
            'readContract',
          )({
            address: LEGACY_REGISTRY,
            abi: registryRecordExistsSnippet,
            functionName: 'recordExists',
            args: [namehash(subname)],
          }),
          (e) => e as ReadContractErrorType,
        ).mapErr(fail(`Could not check ${shown}`))
      : true
  // An expired V1 subname still resolves, so it blocks the delete too.
  const subnameCount = yield* getSubnamesCount({
    name: subname,
    protocolVersion: 'ENSv1',
    includeExpired: true,
  }).mapErr(fail(`Could not check ${shown}`))

  const gate = getV1SubnameDeleteAccess(
    parent,
    {
      labelName,
      wrapping:
        owner.ownershipLevel !== 'nameWrapper'
          ? { isWrapped: false }
          : wrapped && {
              isWrapped: true,
              parentCannotControl: wrapped.fuses.parent.PARENT_CANNOT_CONTROL,
              isLocked: wrapped.fuses.child.CANNOT_UNWRAP,
            },
      subnameCount,
      holder: owner.owner ?? null,
      isInOldRegistry: !hasRegistryRecord,
    },
    account,
  )
  if (!gate) {
    return refuse(`You can’t delete ${shown}.`, {
      kind: 'refused',
      reason: 'not-holder',
    })
  }
  if (gate.reason !== 'ok') {
    return refuse(`${shown} can’t be deleted.`, {
      kind: 'refused',
      reason: gate.reason,
    })
  }
  if (gate.target !== target) {
    return refuse(
      `${shown} changed since the list loaded. Refresh and try again.`,
      { kind: 'changed', target: gate.target },
    )
  }
  return ok(undefined)
})

/**
 * The checks run before the delete modal opens. The table's rows come from
 * the indexer, so this re-reads the parent once and each subname on-chain, with
 * its own subnames, and refuses unless every queued write still applies: as the
 * parent's holder, or as the subname's own holder.
 */
export const prepareDeleteV1SubnamesSubmit = ResultFn(async function* ({
  parentName,
  account,
  deletes,
}: PrepareDeleteV1SubnamesSubmitParams) {
  const state = yield* getV1NameState({ name: parentName }).mapErr(
    fail(`Could not check ${parentName}`),
  )
  const parentGate = state ? getV1SubnameParentGate(state, account) : null
  const parent = parentGate?.reason === 'ok' ? parentGate.parent : null
  const client = yield* safeGetClient().mapErr(fail('Failed to get client'))
  yield* ResultAsync.combine(
    deletes.map((entry) =>
      checkSubname(client, parentName, parent, account, entry),
    ),
  )
  return ok(undefined)
})
