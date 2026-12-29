import { CopyButton } from '@/components/CopyButton'
import { cn } from '@/lib/utils'
import type { ResolverNode } from '../hooks/useResolverOverview'

/** The original spelling may normalize to a different node when pasted. */
export const ResolverNodeName = ({
  node,
  className,
}: {
  readonly node: Pick<ResolverNode, 'name' | 'displayName'>
  readonly className?: string
}) => (
  <>
    <span className={cn('text-entity-base', className)}>
      {node.displayName ?? node.name}
    </span>
    <CopyButton value={node.name} />
  </>
)
