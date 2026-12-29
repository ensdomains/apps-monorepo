import type { ResolverNode } from '../hooks/useResolverOverview'

type NodeIdentity = Pick<ResolverNode, 'id' | 'name' | 'displayName'>

/** A bare namehash identifies a binding but is not a name to resolve or link. */
export const hasNodeName = (node: NodeIdentity) => node.name !== node.id

export const matchesNode = (node: NodeIdentity, search: string) => {
  const term = search.toLowerCase()
  return [node.displayName, node.name, node.id].some((value) =>
    value?.toLowerCase().includes(term),
  )
}
