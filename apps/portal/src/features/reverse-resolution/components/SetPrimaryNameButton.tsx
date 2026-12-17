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

const ResolverChangeOption = ({ name }: { readonly name: string }) => {
  const { canSet } = useCanSetResolver({ name })
  return canSet ? (
    <>
      <p className="text-sm">
        You can also switch to a resolver you control. Existing records won’t
        carry over automatically.
      </p>
      <DialogFooter>
        <Button asChild>
          <Link to="/$name/change-resolver" params={{ name }}>
            Change resolver
          </Link>
        </Button>
      </DialogFooter>
    </>
  ) : null
}

export const SetPrimaryNameButton = ({
  name,
  isExpired,
  size,
  fallbackTransactions,
}: {
  readonly name: string
  readonly isExpired: boolean
  readonly size?: 'sm' | 'default'
  readonly fallbackTransactions?: readonly Transaction[]
}) => {
  const { isOffered, shouldShowResolverSetup, start, transactions } =
    useSetPrimaryNameFlow({
      name,
      isExpired,
    })

  return (
    <>
      {shouldShowResolverSetup && (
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
                {name} must point to your wallet first. You can’t edit the ETH
                address on the current resolver. Ask the resolver manager to set
                it to your wallet address, then return here to set your primary
                name.
              </DialogDescription>
            </DialogHeader>
            <ResolverChangeOption name={name} />
          </DialogContent>
        </Dialog>
      )}
      {isOffered && (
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
