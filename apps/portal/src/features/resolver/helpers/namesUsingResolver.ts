import type { ResolverNode } from '@/features/resolver/hooks/useResolverOverview'

/** The names whose current resolver is `resolver`; a name that moved elsewhere no longer uses it. */
export const namesUsingResolver = (
  nodes: readonly ResolverNode[],
  resolver: string,
): ResolverNode[] =>
  nodes.filter(
    (node) => node.resolver?.address.toLowerCase() === resolver.toLowerCase(),
  )
