import { getDestinationContracts } from '@ens-apps/smart-account'
import { t } from '@lingui/core/macro'
import {
  type Address,
  isAddressEqual,
  labelhash,
  type PublicClient,
  toFunctionSelector,
  zeroAddress,
} from 'viem'
import {
  registryGetStateAbi,
  STATUS_REGISTERED,
} from './orphanRegistrationCleanup'

// The registrar reverts with this once the label is taken, from both
// `getRegisterPrice` and `register`. Our ABIs don't declare it, so viem only
// reports the raw selector.
const NAME_NOT_AVAILABLE_SELECTOR = toFunctionSelector(
  'NameNotAvailable(string)',
)
const NAME_NOT_AVAILABLE_IN_TEXT = new RegExp(
  `(?<![0-9a-f])${NAME_NOT_AVAILABLE_SELECTOR}`,
  'i',
)
const MAX_CAUSE_DEPTH = 10

const causeChain = (error: unknown): readonly Error[] => {
  const chain: Error[] = []
  let current: unknown = error
  while (current instanceof Error && chain.length < MAX_CAUSE_DEPTH) {
    chain.push(current)
    current = current.cause
  }
  return chain
}

const startsWithSelector = (value: unknown): boolean =>
  typeof value === 'string' &&
  value.toLowerCase().startsWith(NAME_NOT_AVAILABLE_SELECTOR)

const isNameNotAvailableRevert = (error: Error): boolean => {
  const fields = error as unknown as Record<string, unknown>
  const data = fields.data
  const decodedName =
    typeof data === 'object' && data !== null
      ? (data as Record<string, unknown>).errorName
      : undefined

  return (
    decodedName === 'NameNotAvailable' ||
    [fields.signature, fields.raw, data].some(startsWithSelector) ||
    NAME_NOT_AVAILABLE_IN_TEXT.test(error.message)
  )
}

/** The registrar refused because someone else already holds the name. */
export const isNameNotAvailableError = (error: unknown): boolean =>
  causeChain(error).some(isNameNotAvailableRevert)

// The emissary wraps every validator rejection this way, not only a revoked session.
const INVALID_SIGNATURE_SELECTOR = toFunctionSelector('InvalidSignature()')
const INVALID_SIGNATURE_IN_TEXT = new RegExp(
  `(?<!\\w)InvalidSignature\\(\\)|(?<![0-9a-f])${INVALID_SIGNATURE_SELECTOR}(?![0-9a-f])`,
  'i',
)

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {}

// Reads the SDK error's `context`, which the cause chain reaches through a `TransactionSubmissionError`.
const isInvalidSignatureRejection = (error: Error): boolean => {
  const context = asRecord(asRecord(error).context)
  return (
    context.category === 'INVALID_SIGNATURE' ||
    context.errorSelector === INVALID_SIGNATURE_SELECTOR ||
    INVALID_SIGNATURE_IN_TEXT.test(error.message)
  )
}

/** The orchestrator refused an intent's signature (`InvalidSignature()`). */
export const isInvalidSignatureError = (error: unknown): boolean =>
  causeChain(error).some(isInvalidSignatureRejection)

/** A refused signature means a revoked session only when the screen opened after a reset. */
export const isSessionRevokedFailure = (params: {
  readonly wasSessionAccessReset: boolean
  readonly isSignatureRejected: boolean
}): boolean => params.wasSessionAccessReset && params.isSignatureRejected

const INSUFFICIENT_BALANCE = 'INSUFFICIENT_BALANCE'

// A refused route lists one code per strategy; a refused simulation has one category.
const isInsufficientBalanceRefusal = (error: Error): boolean => {
  const context = 'context' in error ? error.context : undefined
  if (typeof context !== 'object' || context === null) return false

  return (
    ('category' in context && context.category === INSUFFICIENT_BALANCE) ||
    ('failureCodes' in context &&
      Array.isArray(context.failureCodes) &&
      context.failureCodes.includes(INSUFFICIENT_BALANCE))
  )
}

/** Why a run failed, when the failure screen has something specific to say. */
export type RegistrationFailureReason = 'insufficientFunds'

/** `insufficientFunds` when the orchestrator refused because the smart account can't pay, e.g. its funds were withdrawn. */
export const getRegistrationFailureReason = (
  error: unknown,
): RegistrationFailureReason | undefined =>
  causeChain(error).some(isInsufficientBalanceRefusal)
    ? 'insufficientFunds'
    : undefined

const INVALID_PARAMS_CODE = -32602

// By name and code, not `instanceof`: neither survives a minified bundle.
// Walks `cause` itself because a provider can reject with a plain object.
const isInvalidParamsRefusal = (error: unknown): boolean => {
  let current: unknown = error
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    const { name, code, cause } = asRecord(current)
    if (name === 'InvalidParamsRpcError' || code === INVALID_PARAMS_CODE) {
      return true
    }
    current = cause
  }
  return false
}

/**
 * A readable one-liner for the failure screen. viem's `message` appends the
 * contract call, args, docs link and version; `shortMessage` leaves those out.
 */
export const getRegistrationFailureMessage = (
  error: unknown,
): string | undefined => {
  const chain = causeChain(error)
  const [outer] = chain
  if (!outer) return undefined

  // viem's text for it ("Invalid parameters were provided to the RPC method")
  // tells the user nothing, and a retry has gone through.
  if (isInvalidParamsRefusal(error)) {
    return t`This step could not be processed. Try again.`
  }

  const shortMessage = chain
    .map((e) => (e as unknown as Record<string, unknown>).shortMessage)
    .find((value): value is string => typeof value === 'string' && !!value)

  return (shortMessage ?? outer.message).replace(/\s+/g, ' ').trim()
}

/**
 * Whether another address now holds the name, read from the registry.
 * A failed read counts as "no", so the generic failure screen stays.
 */
export const isNameTakenByOther = async (params: {
  readonly label: string
  readonly owner: Address
  readonly chainId: number
  readonly publicClient: PublicClient
}): Promise<boolean> => {
  try {
    const state = await params.publicClient.readContract({
      address: getDestinationContracts(params.chainId).ethRegistry,
      abi: registryGetStateAbi,
      functionName: 'getState',
      args: [BigInt(labelhash(params.label))],
    })

    return (
      Number(state.status) === STATUS_REGISTERED &&
      !isAddressEqual(state.latestOwner, zeroAddress) &&
      !isAddressEqual(state.latestOwner, params.owner)
    )
  } catch {
    return false
  }
}
