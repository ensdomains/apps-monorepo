import { Button } from '@/components/ui/button'
import { TransactionModal } from '@/features/transaction-manager/components/TransactionModal'
import type { Transaction } from '@/features/transaction-manager/types'
import { useSetPrimaryNameFlow } from '../hooks/useSetPrimaryNameFlow'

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
  const { isOffered, start, transactions } = useSetPrimaryNameFlow({
    name,
    isExpired,
  })

  return (
    <>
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
