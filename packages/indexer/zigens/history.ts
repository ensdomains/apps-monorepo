import { Result } from 'neverthrow'
import { type Address, type Hex, isAddress, isHex } from 'viem'
import type {
  HistoryEvent,
  HistoryEventData,
  HistoryEventKind,
  HistoryEventType,
} from '../reads/history.types'
import { diffPowers, type RoleContract } from '../shared/powers'
import { secondsToDate, toAccount, toHash } from '../shared/values'
import { isChildOf } from './filters'
import type { ZigensEvent } from './zigens.types'

// zigens sends uint256 as bare JSON numbers; strings match whole first, so their digits stay untouched.
const STRING_OR_LONG_INTEGER =
  /"(?:[^"\\]|\\.)*"|(?<![\w.])(-?\d{16,})(?![\w.])/g

const parseJson = Result.fromThrowable(
  (json: string): unknown =>
    JSON.parse(
      json.replace(STRING_OR_LONG_INTEGER, (match, integer?: string) =>
        integer === undefined ? match : `"${integer}"`,
      ),
    ),
  (cause) => cause,
)

/** An event's `data` JSON, with long integers kept as decimal strings; `{}` when it is not an object. */
export const parseEventData = (
  data: string | null,
): Readonly<Record<string, unknown>> =>
  parseJson(data ?? '{}')
    .map((parsed) =>
      typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? Object.fromEntries(Object.entries(parsed))
        : {},
    )
    .unwrapOr({})

const str = (value: unknown): string | undefined =>
  typeof value === 'string'
    ? value
    : typeof value === 'number'
      ? String(value)
      : undefined

const account = (value: unknown) => toAccount(str(value)) ?? undefined

// Unlike `account`, keeps the zero address, which marks a mint or a burn.
const rawAccount = (value: unknown): Address | undefined => {
  const address = str(value)?.toLowerCase()
  return address && isAddress(address, { strict: false }) ? address : undefined
}

const hex = (value: unknown): Hex | undefined => {
  const text = str(value)
  return text && isHex(text) ? text : undefined
}

const contractRef = (chainId: number, value: unknown) => {
  const address = account(value)
  return address && { chain_id: chainId, address }
}

const ZERO_RESOURCE = /^0x0*$/

export type EventContext = Readonly<{
  protocol?: 'v1' | 'v2'
  chainId: number
  /** Role table of the emitting contract. */
  roleContract: RoleContract
  children?: Readonly<{
    parent: string
    parentHash: string
    names?: ReadonlyMap<string, string | null>
  }>
}>

type Input = Readonly<{
  event: ZigensEvent
  data: Readonly<Record<string, unknown>>
  context: EventContext
}>

/** How one zigens event type becomes a bigname row. */
type Mapper = Readonly<{
  type: HistoryEventType
  // Every kind it can produce, so a `kinds` filter can find the zigens types behind it.
  kinds: readonly HistoryEventKind[]
  toKind: (input: Input) => HistoryEventKind
  toData: (input: Input) => HistoryEventData[HistoryEventType]
}>

const toBitmap = (value: unknown) => {
  const text = str(value)
  return text && /^0x[0-9a-f]*$/i.test(text) ? BigInt(text) : 0n
}

const isRoot = ({ data }: Input) => ZERO_RESOURCE.test(str(data.resource) ?? '')

// Matches Zigens' registryRoleVersion: Sepolia switched to root-only renewal here.
const registryScope = (input: Input) => {
  if (
    input.context.roleContract !== 'registry' ||
    input.context.chainId !== 11155111 ||
    input.event.blockNumber < 12_287_093
  )
    return undefined
  return isRoot(input) ? 'root' : 'token'
}

const tokenIdOf = ({ data }: Input) => str(data.tokenId ?? data.id)

const registrationActionId = ({ event, data }: Input) => {
  // Namehash distinguishes equal labels under different parents and survives token regeneration.
  const node = event.namehash ?? event.domain?.id ?? hex(data.namehash)
  return node ? `${event.transactionHash}:${node}` : undefined
}

// The event's domain describes the current registration, even on older writes.
const currentRegistrationId = ({ event, context, data }: Input) => {
  const domain = event.domain
  if (context.protocol === 'v1' || domain?.registrationDate == null) return null
  // A clear in the registration block may precede the grant to the new holder.
  if (
    event.type === 'SubregistryUpdated' &&
    event.timestamp === domain.registrationDate &&
    account(data.subregistry) === undefined
  )
    return null
  return event.timestamp >= domain.registrationDate ? domain.tokenId : null
}

const toRecordTarget = ({ event, data, context }: Input) => ({
  record_id: str(data.recordId),
  resolver: contractRef(
    context.chainId,
    data.resolver ?? event.contractAddress,
  ),
  node: hex(data.namehash ?? data.node),
})

const toCost = (base: string | undefined, premium: string | undefined) =>
  base !== undefined && premium !== undefined
    ? (BigInt(base) + BigInt(premium)).toString()
    : undefined

const toCoinType = ({ data, context, event }: Input) => {
  // The original ENSv1 ETH address event predates multicoin records.
  if (
    context.protocol === 'v1' &&
    event.type === 'AddressChanged' &&
    data.coinType === undefined
  )
    return 60
  const coinType = Number(str(data.coinType))
  return Number.isSafeInteger(coinType) ? coinType : undefined
}

// bigname names the raw event kind; zigens types map onto its vocabulary.
const fixed = (kind: HistoryEventKind) => ({
  kinds: [kind],
  toKind: () => kind,
})

const namedRecord = (prefix: 'text' | 'data'): Mapper => ({
  type: 'record',
  ...fixed('RecordChanged'),
  toData: (input) => ({
    action: 'record_changed',
    key:
      input.data.key === undefined
        ? undefined
        : `${prefix}:${str(input.data.key)}`,
    value: str(input.data.value),
    ...toRecordTarget(input),
  }),
})

const TEXT_RECORD = namedRecord('text')
const DATA_RECORD = namedRecord('data')

const ADDRESS_RECORD: Mapper = {
  type: 'record',
  ...fixed('RecordChanged'),
  toData: (input) => {
    const coinType = toCoinType(input)
    return {
      action: 'record_changed',
      key: coinType === undefined ? undefined : `addr:${coinType}`,
      coin_type: coinType,
      value: str(input.data.address ?? input.data.addr),
      ...toRecordTarget(input),
    }
  },
}

// A record write bigname keys by name alone: contenthash, pubkey, the reverse `name`.
const keyedRecord = (
  key: string,
  toValue: (input: Input) => unknown,
): Mapper => ({
  type: 'record',
  ...fixed('RecordChanged'),
  toData: (input) => ({
    action: 'record_changed',
    key,
    value: str(toValue(input)),
    ...toRecordTarget(input),
  }),
})

const CONTENTHASH_RECORD = keyedRecord(
  'contenthash',
  ({ data }) => data.contentHash ?? data.hash,
)

const NAME_RECORD = keyedRecord('name', ({ data }) => data.name)

const ABI_RECORD: Mapper = {
  type: 'record',
  ...fixed('RecordChanged'),
  toData: (input) => ({
    action: 'record_changed',
    key: `abi:${input.data.contentType}`,
    ...toRecordTarget(input),
  }),
}

const INTERFACE_RECORD: Mapper = {
  type: 'record',
  ...fixed('RecordChanged'),
  toData: (input) => ({
    action: 'record_changed',
    key: `interface:${input.data.interfaceID}`,
    value: str(input.data.implementer),
    ...toRecordTarget(input),
  }),
}

const RECORD_CLEAR: Mapper = {
  type: 'record',
  ...fixed('RecordVersionChanged'),
  toData: (input) => ({
    action: 'record_version_changed',
    record_version: str(input.data.newVersion),
    ...toRecordTarget(input),
  }),
}

const RESOLVER_CHANGE: Mapper = {
  type: 'resolver',
  ...fixed('ResolverChanged'),
  toData: ({ data, context }) => ({
    action: 'resolver_changed',
    resolver: contractRef(context.chainId, data.resolver),
  }),
}

/** Every zigens event type the screens show; any other type is dropped. */
const MAPPERS: Readonly<Record<string, Mapper>> = {
  LabelRegistered: {
    type: 'registration',
    ...fixed('LabelRegistered'),
    toData: (input) => ({
      action: 'registration_granted',
      owner: account(input.data.owner),
      token_id: tokenIdOf(input),
      canonical_id: str(input.data.canonicalId),
      expires_at: str(input.data.expiry),
      // One registration emits this and the controller's NameRegistered.
      action_id: registrationActionId(input),
      action_role: 'registered',
    }),
  },
  NameRegistered: {
    type: 'registration',
    ...fixed('RegistrationGranted'),
    // A v1 label id is not a versioned ENSv2 token id.
    toData: (input) =>
      input.context.protocol === 'v1'
        ? {
            action: 'registration_granted',
            registrant: account(input.data.owner),
            owner: account(input.data.owner),
            expires_at: str(input.data.expires),
          }
        : {
            action: 'registration_granted',
            owner: account(input.data.owner),
            token_id: tokenIdOf(input),
            payment_token: contractRef(
              input.context.chainId,
              input.data.paymentToken,
            ),
            base_cost: str(input.data.basePrice),
            premium: str(input.data.premium),
            cost: toCost(str(input.data.basePrice), str(input.data.premium)),
            referrer: hex(input.data.referrer),
            action_id: registrationActionId(input),
            action_role: 'linked',
          },
  },
  NameRenewed: {
    type: 'renewal',
    ...fixed('RegistrationRenewed'),
    toData: ({ data }) => ({
      action: 'registration_renewed',
      expires_at: str(data.expires),
    }),
  },
  ExpiryUpdated: {
    type: 'expiry',
    ...fixed('ExpiryChanged'),
    toData: ({ data }) => ({
      action: 'expiry_changed',
      expires_at: str(data.newExpiry ?? data.expiry),
    }),
  },
  LabelUnregistered: {
    type: 'release',
    ...fixed('RegistrationReleased'),
    toData: () => ({ action: 'registration_released' }),
  },
  Transfer: {
    type: 'transfer',
    ...fixed('TokenControlTransferred'),
    toData: (input) => ({
      action: 'token_transferred',
      // The zero address marks a mint, which the screens rely on seeing.
      from: rawAccount(input.data.from),
      to: account(input.data.to ?? input.data.owner),
      operator: account(input.data.operator),
      token_id: tokenIdOf(input),
    }),
  },
  ResolverUpdated: RESOLVER_CHANGE,
  ResolverUpdate: RESOLVER_CHANGE,
  RegistryTransfer: {
    type: 'transfer',
    ...fixed('TokenControlTransferred'),
    toData: ({ data }) => ({
      action: 'token_transferred',
      to: account(data.owner),
    }),
  },
  NameWrapped: {
    type: 'authority',
    ...fixed('AuthorityTransferred'),
    toData: ({ data }) => ({
      action: 'name_wrapped',
      owner: account(data.owner),
      fuses: typeof data.fuses === 'number' ? data.fuses : undefined,
      expires_at: str(data.expiry),
    }),
  },
  NameUnwrapped: {
    type: 'authority',
    ...fixed('AuthorityTransferred'),
    toData: ({ data }) => ({
      action: 'name_unwrapped',
      owner: account(data.owner),
    }),
  },
  FusesSet: {
    type: 'permission',
    ...fixed('PermissionChanged'),
    toData: ({ data }) => ({
      action: 'permission_changed',
      fuses: typeof data.fuses === 'number' ? data.fuses : undefined,
    }),
  },
  NameMigrated: {
    type: 'migration',
    ...fixed('MigrationApplied'),
    toData: () => ({ action: 'migration_applied' }),
  },
  Linked: {
    type: 'resolver',
    ...fixed('ResolverRecordLinked'),
    toData: ({ event, data, context }) => ({
      action: 'resolver_record_linked',
      record_id: str(data.recordId ?? data.id),
      node: hex(data.node ?? data.namehash),
      resolver: contractRef(context.chainId, event.contractAddress),
    }),
  },
  TextUpdated: TEXT_RECORD,
  DataUpdated: DATA_RECORD,
  DataChanged: DATA_RECORD,
  ContenthashUpdated: CONTENTHASH_RECORD,
  ContenthashChanged: CONTENTHASH_RECORD,
  PubkeyChanged: keyedRecord('pubkey', () => undefined),
  NameChanged: NAME_RECORD,
  NameUpdated: NAME_RECORD,
  VersionChanged: RECORD_CLEAR,
  Cleared: RECORD_CLEAR,
  TextChanged: TEXT_RECORD,
  AddressUpdated: ADDRESS_RECORD,
  AddressChanged: ADDRESS_RECORD,
  ABIChanged: ABI_RECORD,
  ABIUpdated: ABI_RECORD,
  InterfaceChanged: INTERFACE_RECORD,
  InterfaceUpdated: INTERFACE_RECORD,
  SubregistryUpdated: {
    type: 'subregistry',
    ...fixed('SubregistryChanged'),
    toData: ({ data, context }) => ({
      action: 'subregistry_changed',
      canonical_id: str(data.canonicalId),
      subregistry: contractRef(context.chainId, data.subregistry),
    }),
  },
  ReverseClaimed: {
    type: 'primary_name',
    ...fixed('ReverseChanged'),
    toData: ({ data }) => ({
      action: 'reverse_claimed',
      address: account(data.address ?? data.addr),
      reverse_node: hex(data.node),
    }),
  },
  EACRolesChanged: {
    type: 'permission',
    kinds: ['RootPermissionChanged', 'EACRolesChanged'],
    toKind: (input) =>
      isRoot(input) ? 'RootPermissionChanged' : 'EACRolesChanged',
    toData: (input) => {
      const { powers, addedPowers, removedPowers } = diffPowers(
        toBitmap(input.data.oldRoleBitmap),
        toBitmap(input.data.newRoleBitmap),
        input.context.roleContract,
        registryScope(input),
      )
      return {
        action: 'permission_changed',
        address: account(input.data.account),
        grant_scope: isRoot(input)
          ? { kind: 'root', detail: {} }
          : {
              kind:
                input.context.roleContract === 'registry'
                  ? 'registry'
                  : 'registration',
              detail: {},
            },
        powers,
        added_powers: addedPowers,
        removed_powers: removedPowers,
      }
    },
  },
}

/** zigens event types that produce each bigname type, for a `types` filter. */
export const toZigensTypes = (
  types: readonly HistoryEventType[],
): readonly string[] =>
  Object.entries(MAPPERS)
    .filter(([, { type }]) => types.includes(type))
    .map(([zigensType]) => zigensType)

/** zigens event types that produce each bigname kind, for a `kinds` filter. */
export const toZigensTypesForKinds = (
  kinds: readonly HistoryEventKind[],
): readonly string[] =>
  Object.entries(MAPPERS)
    .filter(([, mapper]) => mapper.kinds.some((kind) => kinds.includes(kind)))
    .map(([zigensType]) => zigensType)

/** Drops `undefined` keys, which bigname omits on the wire. */
const compact = <Data extends object>(data: Data): Data =>
  Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined),
  ) as Data

// zigens ids an event `<transaction hash>-<log index>`.
const toLogIndex = (id: string): number | null => {
  const index = Number(/-(\d+)$/.exec(id)?.[1] ?? Number.NaN)
  return Number.isSafeInteger(index) ? index : null
}

/** A zigens event as a history row; null for an event type the screens never show. */
export const toHistoryEvent = (
  event: ZigensEvent,
  context: EventContext,
): HistoryEvent | null => {
  const mapper = MAPPERS[event.type]
  if (!mapper) return null
  const input: Input = { event, data: parseEventData(event.data), context }
  const child = context.children?.names?.get(event.namehash ?? '')
  const linkedName = event.domain?.name ?? event.name
  const isChild =
    context.children !== undefined &&
    mapper.type === 'registration' &&
    (child !== undefined ||
      (linkedName !== null && isChildOf(linkedName, context.children.parent)))
  // A shared subregistry can emit registrations for more than one parent.
  if (
    context.protocol === 'v2' &&
    context.children &&
    !isChild &&
    event.namehash !== context.children.parentHash &&
    linkedName !== context.children.parent
  )
    return null
  // `type` and `data` come from one mapper, which TypeScript cannot correlate.
  return {
    id: event.id,
    name: isChild
      ? (child ?? linkedName)
      : (event.name ?? event.domain?.name ?? null),
    ...(isChild && { subject: 'child' }),
    registrationId: currentRegistrationId(input),
    blockNumber: event.blockNumber,
    timestamp: secondsToDate(event.timestamp),
    transactionHash: toHash(event.transactionHash),
    logIndex: toLogIndex(event.id),
    contractAddress: toAccount(event.contractAddress),
    kind: mapper.toKind(input),
    type: mapper.type,
    data: compact(mapper.toData(input)),
  } as HistoryEvent
}
