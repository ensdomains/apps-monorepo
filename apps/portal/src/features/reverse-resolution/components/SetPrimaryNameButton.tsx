import { BadgeCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TransactionModal } from '@/features/transaction-manager/components/TransactionModal'
import { useSetPrimaryNameFlow } from '../hooks/useSetPrimaryNameFlow'

/** Name-page entry point; renders only when the connected account can set it. */
export const SetPrimaryNameButton = ({
  name,
  isExpired,
}: {
  readonly name: string
  readonly isExpired: boolean
}) => {
  const { isOffered, start, transactions } = useSetPrimaryNameFlow({
    name,
    isExpired,
  })

  return (
    <>
      {isOffered && (
        <Button type="button" variant="outline" onClick={() => void start()}>
          <BadgeCheck className="size-4" />
          Set as primary
        </Button>
      )}
      {/* Stays mounted: a landed write hides the button before the flow ends. */}
      <TransactionModal transactions={transactions} />
    </>
  )
}
