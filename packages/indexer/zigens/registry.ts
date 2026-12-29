import type {
  BoundName,
  NameRef,
  RecordResource,
  Registry,
  RegistryLabel,
  ResolverLink,
  ResolverRoleGrant,
  RootRoleGrant,
} from '../reads/registry.types'
import { toPowerName } from '../shared/powers'
import { secondsToDate, toAccount, toHash } from '../shared/values'
import type {
  NamedResource,
  RegistryRow,
  ResolverActivity,
  ResolverBinding,
  RoleAssignment,
  V2Domain,
} from './zigens.types'

const ZERO_RESOURCE = /^0x0*$/

export const isRootResource = (resource: string) => ZERO_RESOURCE.test(resource)

export const toRegistry = (registry: RegistryRow): Registry => ({
  address: toAccount(registry.address) ?? toHash(registry.address),
  // zigens serves an empty name for a registry nothing points at.
  name: registry.name
    ? { name: registry.name, namehash: toHash(registry.namehash) }
    : null,
  createdBlock: registry.createdBlock,
  createdAt: secondsToDate(registry.createdAt),
  createdTransactionHash: null,
  labelCount: registry.labelCount,
  referencedBy: {
    items: registry.referencedByConnection.edges.map(
      ({ node }): NameRef => ({
        name: node.normalizedName ?? node.name ?? node.id,
        namehash: toHash(node.id),
      }),
    ),
    nextCursor: registry.referencedByConnection.pageInfo.hasNextPage
      ? registry.referencedByConnection.pageInfo.endCursor
      : null,
    totalCount: registry.referencedByCount,
  },
})

const registryName = (domain: V2Domain) =>
  domain.name || `[${toHash(domain.labelhash).slice(2)}]`

export const toRegistryLabel = (
  domain: V2Domain,
  includeCounts: boolean | undefined,
): RegistryLabel => ({
  name: registryName(domain),
  displayName: domain.normalizedName || registryName(domain),
  namehash: toHash(domain.id),
  labelhash: toHash(domain.labelhash),
  owner: toAccount(domain.owner.id),
  expiresAt: secondsToDate(domain.expiryDate),
  ...(includeCounts && { roleHolderCount: domain.roleHolderCount }),
})

export const toV2BoundName = (
  domain: Pick<V2Domain, 'id' | 'name' | 'owner' | 'protocol'>,
): BoundName | null =>
  domain.protocol !== 'v2'
    ? null
    : {
        name: domain.name ?? domain.id,
        namehash: toHash(domain.id),
        owner: toAccount(domain.owner.id),
      }

/** Each binding repeats every explicit link on its effective record, including the default node. */
export const resolverLinkPage = (
  bindings: readonly ResolverBinding[],
  previous: readonly string[],
) => {
  const seen = new Set(previous)
  const items: ResolverLink[] = []
  for (const { linkedNames } of bindings) {
    const record = linkedNames?.[0]
    if (!record || seen.has(record.recordId)) continue
    seen.add(record.recordId)
    for (const link of linkedNames ?? []) {
      items.push({
        recordId: link.recordId,
        namehash: toHash(link.namehash),
        isDefault: ZERO_RESOURCE.test(link.namehash),
        name: link.name || null,
      })
    }
  }
  return { items, seen: [...seen] }
}

const toDecimal = (hex: string) =>
  /^0x[0-9a-f]+$/i.test(hex) ? BigInt(hex).toString() : null

const toRecordResource = ({
  resource,
  recordKind,
  recordKey,
  coinType,
}: NamedResource): RecordResource | null => {
  const hash = toHash(resource)
  const number = /^\d+$/.test(coinType) ? BigInt(coinType) : null
  switch (recordKind) {
    case 'addr':
      return { hash, kind: 'address', coinType: number }
    case 'abi':
      return { hash, kind: 'abi', contentType: number }
    case 'interface':
      return /^0x[\da-f]{8}$/i.test(recordKey)
        ? { hash, kind: 'interface', interfaceId: toHash(recordKey) }
        : null
    case 'text':
    case 'data':
      return { hash, kind: recordKind, key: recordKey }
    default:
      return null
  }
}

export const toResolverRoleGrants = (
  role: RoleAssignment,
  resources: readonly NamedResource[],
): readonly ResolverRoleGrant[] => {
  const account = toAccount(role.account)
  if (!account) return []
  const powers = role.permissions.map(toPowerName)
  const eacResource = toDecimal(role.resource)
  const matches = resources.flatMap((entry) =>
    entry.protocol === 'v2' &&
    eacResource !== null &&
    toDecimal(entry.resource) === eacResource &&
    powers.some(
      (power) =>
        power === `set_${entry.recordKind}` ||
        power === `admin_set_${entry.recordKind}`,
    )
      ? (toRecordResource(entry) ?? [])
      : [],
  )
  return (matches.length ? matches : [null]).map((recordResource) => ({
    account,
    // zigens has no registration handle; the EAC resource identifies the grant.
    registrationId: null,
    powers,
    eacResource,
    recordResource,
    name: role.name,
    grantedAt: {
      blockNumber: role.blockNumber,
      timestamp: secondsToDate(role.timestamp),
      transactionHash: toHash(role.transactionHash),
    },
  }))
}

export const toRootRoleGrant = (role: RoleAssignment): RootRoleGrant | null => {
  const account = toAccount(role.account)
  return account && isRootResource(role.resource)
    ? { account, powers: role.permissions.map(toPowerName) }
    : null
}

export const groupRoles = (
  roles: readonly RoleAssignment[],
): ReadonlyMap<string, readonly RoleAssignment[]> => {
  const groups = new Map<string, RoleAssignment[]>()
  for (const role of roles) {
    if (role.name === null || isRootResource(role.resource)) continue
    groups.set(role.name, [...(groups.get(role.name) ?? []), role])
  }
  return groups
}

// Zigens selects the latest EAC generation; its low 32 bits are independent of the token version.
export const labelPowers = (
  domain: V2Domain,
  roles: readonly RoleAssignment[],
) => {
  const registry = domain.parent?.subregistry?.address.toLowerCase()
  const powers = roles.flatMap((role) =>
    role.contractAddress.toLowerCase() === registry &&
    /^0x[\da-f]+$/i.test(role.resource) &&
    BigInt(role.resource) >> 32n === BigInt(domain.labelhash) >> 32n
      ? role.permissions.map(toPowerName)
      : [],
  )
  return [...new Set(powers)]
}

/** Indexed when either source has seen the contract act as a resolver: an event, a role, or a name bound to it. */
export const isIndexedResolver = (
  v2: ResolverActivity,
  v1Rows: readonly unknown[],
): boolean =>
  (v2.resolver !== null &&
    (v2.resolver.events.length > 0 || v2.resolver.roleHolderCount > 0)) ||
  v2.resolvers.length > 0 ||
  v1Rows.length > 0
