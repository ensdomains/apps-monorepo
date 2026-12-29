import type { ResolverNode, ResolverRole } from '../hooks/useResolverOverview'

type NodeName = Pick<ResolverNode, 'name' | 'displayName'>

/** Fall back to case-insensitive matching only for spellings not bound separately. */
export const rolesForNode = (
  roles: readonly ResolverRole[],
  node: NodeName,
  loaded: readonly NodeName[] = [],
): readonly ResolverRole[] => {
  const legacyNames = new Set(
    loaded.flatMap(({ displayName }) => (displayName ? [displayName] : [])),
  )
  return roles.filter(({ name }) => {
    if (!name) return false
    if (name === node.name || name === node.displayName) return true
    return (
      !node.displayName &&
      !legacyNames.has(name) &&
      name.toLowerCase() === node.name.toLowerCase()
    )
  })
}
