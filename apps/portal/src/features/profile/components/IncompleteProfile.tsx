import { ErrorMessage } from '@/components/ErrorMessage'
import { LoadingSpinner } from '@/components/LoadingSpinner'

export const IncompleteProfile = ({
  isFetching,
}: {
  readonly isFetching: boolean
}) =>
  isFetching ? (
    <LoadingSpinner title="Loading profile..." />
  ) : (
    <ErrorMessage
      title="Records unavailable"
      description="Could not confirm whether this name resolves. Try again later."
    />
  )
