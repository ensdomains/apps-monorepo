import type { QueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { useCanSetResolver } from '@/features/resolver/hooks/useCanSetResolver'
import { TransactionModal } from '@/features/transaction-manager/components/TransactionModal'
import type { Transaction } from '@/features/transaction-manager/types'
import { useSetPrimaryNameFlow } from '../hooks/useSetPrimaryNameFlow'

const ResolverSetupActions = ({
  name,
  isMissing,
  isChecking,
  hasCheckError,
  hasResolverPermissionError,
  checkAgain,
}: {
  readonly name: string
  readonly isMissing: boolean
  readonly isChecking: boolean
  readonly hasCheckError: boolean
  readonly hasResolverPermissionError: boolean
  readonly checkAgain: (
    refetchPermission: (client: QueryClient) => Promise<void>,
  ) => void
}) => {
  const { canSet, refetchPermission } = useCanSetResolver({ name })
  const shouldShowChange =
    isChecking || hasCheckError || hasResolverPermissionError ? false : canSet
  return (
    <>
      {hasCheckError && (
        <p role="alert" className="text-sm text-destructive">
          Couldn’t check the ETH address and permissions. Please try again.
        </p>
      )}
      {hasResolverPermissionError && (
        <p role="alert" className="text-sm text-destructive">
          Couldn’t check whether you can change the resolver. Please try again.
        </p>
      )}
      {shouldShowChange && isMissing === false && (
        <p className="text-sm">
          You can also switch to a resolver you control. Existing records won’t
          carry over automatically.
        </p>
      )}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={isChecking}
          onClick={() => checkAgain(refetchPermission)}
        >
          {isChecking ? 'Checking…' : 'Check again'}
        </Button>
        {shouldShowChange && (
          <Button asChild>
            <Link to="/$name/change-resolver" params={{ name }}>
              {isMissing ? 'Set resolver' : 'Change resolver'}
            </Link>
          </Button>
        )}
      </DialogFooter>
    </>
  )
}

export const SetPrimaryNameButton = ({
  name,
  isExpired,
  canStart = true,
  size,
  fallbackTransactions,
}: {
  readonly name: string
  readonly isExpired: boolean
  readonly canStart?: boolean
  readonly size?: 'sm' | 'default'
  readonly fallbackTransactions?: readonly Transaction[]
}) => {
  const {
    isOffered,
    canResume,
    shouldShowResolverSetup,
    setupReason,
    checkAgain,
    isChecking,
    hasCheckError,
    hasResolverPermissionError,
    start,
    transactions,
  } = useSetPrimaryNameFlow({
    name,
    isExpired,
  })

  const isMissing = setupReason === 'missing-resolver'
  return (
    <>
      {canStart && shouldShowResolverSetup && (
        <Dialog>
          <DialogTrigger asChild>
            <Button type="button" size={size} variant="outline">
              Set primary name
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Set primary name</DialogTitle>
              <DialogDescription className="wrap-anywhere">
                {isMissing
                  ? `${name} has no resolver. Set a resolver first or ask someone with permission to set one for this name. Then check again to continue.`
                  : `${name} must point to your wallet first. You can’t edit the ETH address on the current resolver. Ask the resolver manager to set it to your wallet address, then check again.`}
              </DialogDescription>
            </DialogHeader>
            <ResolverSetupActions
              name={name}
              isMissing={isMissing}
              isChecking={isChecking}
              hasCheckError={hasCheckError}
              hasResolverPermissionError={hasResolverPermissionError}
              checkAgain={checkAgain}
            />
          </DialogContent>
        </Dialog>
      )}
      {(canResume || (canStart && isOffered)) && (
        <Button
          type="button"
          size={size}
          variant="outline"
          onClick={() => void start()}
        >
          Set primary name
        </Button>
      )}
      {/* Stays mounted: a landed write hides the button before the flow ends. */}
      <TransactionModal
        transactions={
          transactions.length ? transactions : (fallbackTransactions ?? [])
        }
      />
    </>
  )
}
