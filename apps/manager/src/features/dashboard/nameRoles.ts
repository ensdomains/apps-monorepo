import type { NameRelation, ProtocolVersion } from '@ens-apps/indexer/reads'

/** `roles`: an ENSv2 name's role holder, which ENSv1's single manager does not describe. */
export type NameRole = 'owner' | 'manager' | 'roles'

export const NAME_ROLE_ORDER: readonly NameRole[] = [
  'owner',
  'manager',
  'roles',
]

// bigname's `owner` is the token holder; on ENSv1 a registry controller manages.
export const toNameRoles = (
  relations: readonly NameRelation[],
  protocol: ProtocolVersion,
): readonly NameRole[] => {
  const controlRole: NameRole = protocol === 'v1' ? 'manager' : 'roles'
  const hasControlRole =
    relations.includes('manager') || relations.includes('role_holder')
  return NAME_ROLE_ORDER.filter((role) =>
    role === 'owner'
      ? relations.includes('owner')
      : role === controlRole && hasControlRole,
  )
}
