export const recordDiscovery = ({
  isPartial,
  isFetching,
  count,
}: {
  readonly isPartial?: boolean
  readonly isFetching: boolean
  readonly count: number
}) => {
  if (isPartial !== true) return count === 0 ? 'empty' : 'complete'
  if (count > 0) return 'partial'
  return isFetching ? 'loading' : 'unavailable'
}
