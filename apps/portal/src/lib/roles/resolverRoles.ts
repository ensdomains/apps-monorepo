/**
 * Portal-side presentation of the `PermissionedResolver` role model.
 *
 * The bit layout, the setter-scope resources and the calldata `grantSetterRoles`
 * takes all live in `@ensdomains/ensjs/utils/v2`; this module only adds what the
 * UI needs on top: titles and descriptions for the permission list, a readable
 * label for an EAC resource, and grouping role rows by account and scope.
 */

import type { Power, ResolverPower } from '@ens-apps/indexer/bigname'
import {
  computeResolverResource,
  decodeResolverRoleBitmap,
  encodeResolverRoleBitmap,
  type ResolverRole,
  type ResolverSetterScope,
} from '@ensdomains/ensjs/utils/v2'
import { match } from 'ts-pattern'
import { isHex, size, toHex } from 'viem'
import {
  type ResourceId,
  ROOT_RESOURCE_ID,
  resourceIdFromChainValue,
} from '@/lib/resource/resourceId'

export {
  computeResolverResource,
  decodeResolverRoleBitmap,
  encodeResolverRoleBitmap,
  resolverSetterScopeRole,
} from '@ensdomains/ensjs/utils/v2'
export type { ResolverRole, ResolverSetterScope }

/**
 * bigname's power names for a `PermissionedResolver` role, mapped onto the
 * role names its bitmap is built from. `set_pubkey`, `set_alias` and
 * `clear_records` have no bit on this resolver generation.
 */
const RESOLVER_ROLE_BY_POWER: Readonly<Record<ResolverPower, ResolverRole>> = {
  set_addr: 'ROLE_SET_ADDRESS',
  set_text: 'ROLE_SET_TEXT',
  set_contenthash: 'ROLE_SET_CONTENTHASH',
  set_abi: 'ROLE_SET_ABI',
  set_interface: 'ROLE_SET_INTERFACE',
  set_name: 'ROLE_SET_NAME',
  set_data: 'ROLE_SET_DATA',
  link: 'ROLE_LINK',
  can_name: 'ROLE_CAN_NAME',
  upgrade: 'ROLE_UPGRADE',
  admin_set_addr: 'ROLE_SET_ADDRESS_ADMIN',
  admin_set_text: 'ROLE_SET_TEXT_ADMIN',
  admin_set_contenthash: 'ROLE_SET_CONTENTHASH_ADMIN',
  admin_set_abi: 'ROLE_SET_ABI_ADMIN',
  admin_set_interface: 'ROLE_SET_INTERFACE_ADMIN',
  admin_set_name: 'ROLE_SET_NAME_ADMIN',
  admin_set_data: 'ROLE_SET_DATA_ADMIN',
  admin_link: 'ROLE_LINK_ADMIN',
  admin_can_name: 'ROLE_CAN_NAME_ADMIN',
  admin_upgrade: 'ROLE_UPGRADE_ADMIN',
}

const isResolverPower = (power: Power): power is ResolverPower =>
  Object.hasOwn(RESOLVER_ROLE_BY_POWER, power)

export const powersToResolverRoleBitmap = (powers: readonly Power[]): bigint =>
  encodeResolverRoleBitmap(
    powers.flatMap((power) =>
      isResolverPower(power) ? [RESOLVER_ROLE_BY_POWER[power]] : [],
    ),
  )

/** A role a user can be granted from the UI, admin variants excluded. */
export type ResolverPermissionKey = Exclude<ResolverRole, `${string}_ADMIN`>

/** The `_ADMIN` role EAC requires to grant or revoke `role`. */
export const resolverAdminRoleOf = (role: ResolverRole): ResolverRole =>
  (role.endsWith('_ADMIN') ? role : `${role}_ADMIN`) as ResolverRole

type ResolverPermission = {
  key: ResolverPermissionKey
  title: string
  description: string
}

export const resolverPermissions: ResolverPermission[] = [
  {
    key: 'ROLE_SET_ADDRESS',
    title: 'Set Address',
    description: 'Can set address records',
  },
  {
    key: 'ROLE_SET_TEXT',
    title: 'Set Text',
    description: 'Can set text records',
  },
  {
    key: 'ROLE_SET_CONTENTHASH',
    title: 'Set Content Hash',
    description: 'Can set content hash records',
  },
  {
    key: 'ROLE_SET_ABI',
    title: 'Set ABI',
    description: 'Can set ABI records',
  },
  {
    key: 'ROLE_SET_INTERFACE',
    title: 'Set Interface',
    description: 'Can set interface implementer records',
  },
  {
    key: 'ROLE_SET_NAME',
    title: 'Set Name',
    description: 'Can set reverse name records',
  },
  {
    key: 'ROLE_SET_DATA',
    title: 'Set Data',
    description: 'Can set data records',
  },
  {
    key: 'ROLE_LINK',
    title: 'Link',
    description: 'Can link names to shared records',
  },
  {
    key: 'ROLE_CAN_NAME',
    title: 'Name Contract',
    description: 'Can set the contract name of this resolver',
  },
  {
    key: 'ROLE_UPGRADE',
    title: 'Upgrade',
    description: 'Can upgrade the resolver contract',
  },
]

/**
 * The EAC resource covering every name on the resolver.
 *
 * An explicit constant, and the only way to name root scope in this module.
 * No conversion here returns it: an unreadable resource comes back as `null`,
 * because widening "I could not read this" into "everything" is how a grant
 * meant for one scope lands on all of them (WEB-1513).
 */
export const ROOT_RESOURCE: ResourceId = ROOT_RESOURCE_ID
export const ROOT_RESOURCE_LABEL = 'All names'
/** Shown for a grant whose scope the indexer's value does not yield. */
export const UNREADABLE_RESOURCE_LABEL = 'Unreadable scope'

/** Human label for a setter scope. */
export const formatSetterScope = (scope: ResolverSetterScope): string => {
  switch (scope.kind) {
    case 'address':
      return `address (coin type ${scope.coinType})`
    case 'text':
      return `text "${scope.key}"`
    case 'data':
      return `data "${scope.key}"`
    case 'abi':
      return `ABI (content type ${scope.contentType})`
    case 'interface':
      return `interface ${scope.interfaceId}`
  }
}

/**
 * Setter arguments common enough to label without the `ResourceArgument` event.
 * Anything else shows as a truncated resource hash.
 */
const KNOWN_TEXT_KEYS = [
  'avatar',
  'header',
  'description',
  'display',
  'email',
  'keywords',
  'mail',
  'name',
  'notice',
  'location',
  'phone',
  'url',
  'com.github',
  'com.twitter',
  'com.discord',
  'com.reddit',
  'com.linkedin',
  'org.telegram',
  'io.keybase',
  'eth.ens.delegate',
] as const

const KNOWN_COIN_TYPES = [0n, 2n, 3n, 60n, 118n, 144n, 145n, 501n, 0x80000000n]

let knownResourceLabels: Map<bigint, string> | undefined

const buildKnownResourceLabels = (): Map<bigint, string> => {
  const map = new Map<bigint, string>()
  for (const key of KNOWN_TEXT_KEYS) {
    const scope: ResolverSetterScope = { kind: 'text', key }
    map.set(computeResolverResource(scope), formatSetterScope(scope))
  }
  for (const coinType of KNOWN_COIN_TYPES) {
    const scope: ResolverSetterScope = { kind: 'address', coinType }
    map.set(computeResolverResource(scope), formatSetterScope(scope))
  }
  return map
}

/**
 * A resource preimage the resolver revealed through `ResourceArgument`, as the
 * indexer decodes it. Labels any scoped grant, not just the well-known keys.
 */
export type ResourceArgumentLabel = {
  readonly resource: string
  readonly recordKind: string | null
  readonly recordKey: string | null
  readonly coinType: string | null
}

/** The label for one revealed preimage, or null when it carries no argument. */
const labelForNamedResource = (entry: ResourceArgumentLabel): string | null => {
  if (entry.recordKind === 'addr')
    return entry.coinType ? `address (coin type ${entry.coinType})` : null
  if (!entry.recordKey) return null
  return `${entry.recordKind ?? 'record'} "${entry.recordKey}"`
}

/** Build a resource -> label lookup from the indexer's revealed preimages. */
export const buildResourceLabels = (
  named: readonly ResourceArgumentLabel[],
): Map<bigint, string> => {
  const map = new Map<bigint, string>()
  for (const entry of named) {
    const label = labelForNamedResource(entry)
    if (!label) continue
    try {
      map.set(BigInt(entry.resource), label)
    } catch {
      // A resource the indexer could not normalise; fall back to the hash.
    }
  }
  return map
}

const uintCandidates = (entry: ResourceArgumentLabel): bigint[] => [
  ...(entry.coinType && /^\d+$/.test(entry.coinType)
    ? [BigInt(entry.coinType)]
    : []),
  ...(isHex(entry.recordKey) && size(entry.recordKey) === 32
    ? [BigInt(entry.recordKey)]
    : []),
]

const scopeCandidates = (
  role: ResolverRole,
  entry: ResourceArgumentLabel,
): ResolverSetterScope[] =>
  match(role)
    .with('ROLE_SET_TEXT', () =>
      entry.recordKey === null
        ? []
        : [{ kind: 'text' as const, key: entry.recordKey }],
    )
    .with('ROLE_SET_ADDRESS', () =>
      uintCandidates(entry).map((coinType) => ({
        kind: 'address' as const,
        coinType,
      })),
    )
    .with('ROLE_SET_ABI', () =>
      uintCandidates(entry).map((contentType) => ({
        kind: 'abi' as const,
        contentType,
      })),
    )
    .otherwise(() => [])

/** Text, address and ABI scopes behind argument grants, kept only when the preimage hashes back to the resource. */
export const decodeSetterGrants = (
  grants: readonly { readonly resource: bigint; readonly roleBitmap: bigint }[],
  named: readonly ResourceArgumentLabel[],
): ResolverSetterScope[] => {
  const byResource = new Map<bigint, ResourceArgumentLabel>(
    named.flatMap((entry) => {
      const resource = normalizeResource(entry.resource)
      return resource === null ? [] : [[resource, entry] as const]
    }),
  )

  return grants.flatMap(({ resource, roleBitmap }) => {
    const entry = byResource.get(resource)
    if (!entry) return []
    return decodeResolverRoleBitmap(roleBitmap).flatMap((role) => {
      const scope = scopeCandidates(role, entry).find(
        (candidate) => computeResolverResource(candidate) === resource,
      )
      return scope ? [scope] : []
    })
  })
}

/**
 * Label for an EAC resource: root, a revealed setter argument, a well-known
 * one, or its truncated hash.
 */
export const describeResolverResource = (
  resource: bigint | string,
  revealed?: ReadonlyMap<bigint, string>,
): string => {
  const value = typeof resource === 'string' ? BigInt(resource) : resource
  if (value === ROOT_RESOURCE) return ROOT_RESOURCE_LABEL
  const fromChain = revealed?.get(value)
  if (fromChain) return fromChain
  knownResourceLabels ??= buildKnownResourceLabels()
  const known = knownResourceLabels.get(value)
  if (known) return known
  const hex = toHex(value, { size: 32 })
  return `resource ${hex.slice(0, 10)}…${hex.slice(-4)}`
}

type RoleInput = {
  readonly account: string
  /** Null when bigname does not identify the scope. */
  readonly resource: string | null
  readonly roleBitmap: string
}

export type AccountRoleGroup<T extends RoleInput = RoleInput> = {
  readonly account: string
  /** Row identity: the resource as a decimal string, or the raw value when it
   * could not be read. */
  readonly resource: string
  /**
   * The same resource, typed, for the save path to carry straight into
   * calldata instead of re-parsing the string above (WEB-1513).
   *
   * `null` when the indexer's value does not yield one. The row is still
   * listed — hiding it would leave the operator unaware the grant exists — but
   * nothing can be written for it, because the only scope a guess could reach
   * is every name on the resolver.
   */
  readonly resourceId: ResourceId | null
  readonly isRoot: boolean
  readonly resourceLabel: string
  readonly roles: readonly T[]
  readonly decodedRoles: readonly ResolverRole[]
}

/**
 * Null when the indexer hands back a resource we cannot parse. Coercing it to
 * `ROOT_RESOURCE` would merge the row into the account's root grant, and
 * revoking from that row would then target root roles.
 */
const normalizeResource = (resource: string | null): ResourceId | null =>
  resource === null ? null : resourceIdFromChainValue(resource).unwrapOr(null)

/**
 * Groups resolver roles by account and resource. One row per grant scope,
 * because a root grant and an argument grant on the same account are managed
 * with different calls.
 */
export const groupRolesByAccount = <T extends RoleInput>(
  roles: readonly T[],
  revealed?: ReadonlyMap<bigint, string>,
): AccountRoleGroup<T>[] => {
  const grouped = new Map<
    string,
    {
      account: string
      resource: string
      resourceId: ResourceId | null
      roles: T[]
      decodedRoles: ResolverRole[]
    }
  >()

  for (const role of roles) {
    const account = role.account.toLowerCase()
    const resourceId = normalizeResource(role.resource)
    // An unreadable resource keeps its own row, keyed on the raw value: it must
    // never share a group with a readable one, least of all the root grant.
    const resource =
      resourceId === null ? `raw:${role.resource}` : resourceId.toString()
    const decoded = decodeResolverRoleBitmap(BigInt(role.roleBitmap))
    const groupKey = `${account}:${resource}`

    const existing = grouped.get(groupKey)
    if (existing) {
      existing.roles.push(role)
      existing.decodedRoles.push(...decoded)
    } else {
      grouped.set(groupKey, {
        account,
        resource,
        resourceId,
        roles: [role],
        decodedRoles: [...decoded],
      })
    }
  }

  return Array.from(grouped.values()).map((g) => ({
    account: g.account,
    resource: g.resource,
    resourceId: g.resourceId,
    isRoot: g.resourceId === ROOT_RESOURCE,
    resourceLabel:
      g.resourceId === null
        ? UNREADABLE_RESOURCE_LABEL
        : describeResolverResource(g.resourceId, revealed),
    roles: g.roles,
    decodedRoles: g.decodedRoles,
  }))
}

/**
 * Stable identity of a grouped row: one account on one resource. Table rows,
 * the open editor and its draft all key on this, never on a row's position.
 */
export const resolverRoleGroupId = ({
  account,
  resource,
}: Pick<AccountRoleGroup, 'account' | 'resource'>): string =>
  `${account.toLowerCase()}:${resource}`

/** One revoke call: every role `account` holds on one resource. */
export type ResolverRevocation = {
  readonly resource: ResourceId
  readonly resourceLabel: string
  readonly roles: readonly ResolverRole[]
}

/**
 * What "Remove user" has to send to take every role away from `account`: one
 * revocation per resource it holds, root included. `unreadable` when one of
 * its grants has a resource we can't parse, since no revoke could name it and
 * the removal would leave that grant behind.
 */
export type AccountRemovalPlan =
  | {
      readonly type: 'complete'
      readonly revocations: readonly ResolverRevocation[]
    }
  | { readonly type: 'unreadable'; readonly reason?: 'incomplete' }

export const planAccountRemoval = <T extends RoleInput>(
  roles: readonly T[],
  account: string,
  revealed?: ReadonlyMap<bigint, string>,
): AccountRemovalPlan => {
  const target = account.toLowerCase()
  const held = roles.filter((role) => role.account.toLowerCase() === target)

  if (held.some((role) => normalizeResource(role.resource) === null))
    return { type: 'unreadable' }

  const revocations = groupRolesByAccount(held, revealed)
    .filter((group) => group.decodedRoles.length > 0)
    .flatMap((group) =>
      // Unreachable after the `unreadable` return above; kept so a group
      // without a resource can never be turned into a revoke call.
      group.resourceId === null
        ? []
        : [
            {
              // Carried from the group, not re-parsed from its string form.
              resource: group.resourceId,
              resourceLabel: group.resourceLabel,
              roles: group.decodedRoles,
            },
          ],
    )
    // Root first, so the widest grant is the first one taken away.
    .toSorted(
      (a, b) =>
        Number(b.resource === ROOT_RESOURCE) -
        Number(a.resource === ROOT_RESOURCE),
    )

  return { type: 'complete', revocations }
}
