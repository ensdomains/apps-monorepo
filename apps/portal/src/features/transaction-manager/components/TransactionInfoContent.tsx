import type { TransactionMachineActor } from '@ens-apps/transaction-manager'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { Transaction, TransactionModalContentState } from '../types'
import { EstimatedGasCost } from './EstimatedGasCost'
import { NameWrapText } from './NameWrapText'

type TransactionInfoContentProps = {
  readonly transaction: Transaction
  readonly actor: TransactionMachineActor | undefined
  readonly setTransactionModalContentState: (
    state: TransactionModalContentState,
  ) => void
}

export const TransactionInfoContent = ({
  transaction,
  actor,
  setTransactionModalContentState,
}: TransactionInfoContentProps) => {
  return (
    <>
      <DialogHeader className="mb-0 border-b py-3">
        <DialogTitle className="flex items-center gap-1 font-medium text-base">
          <Button
            variant="ghost"
            size="sm"
            className="gap-1 text-small"
            onClick={() =>
              setTransactionModalContentState({ type: 'overview' })
            }
          >
            <ArrowLeft className="size-3" /> Back
          </Button>
          {transaction.title}
        </DialogTitle>
      </DialogHeader>
      <div className="flex flex-col gap-4">
        <div className="flex items-start gap-2 rounded-sm border-b p-4">
          <ArrowRight className="mt-0.5 size-5" />
          <div className="min-w-0 space-y-0.5">
            <h3 className="wrap-anywhere whitespace-normal font-medium text-p leading-snug">
              <NameWrapText text={transaction.transactionName} />
            </h3>
            {transaction.details?.map(({ label, value }) => (
              <p key={label} className="break-all text-smallmono">
                {label}: {value}
              </p>
            ))}
            <p className="text-smallmono">
              {actor?.getSnapshot().value === 'success'
                ? 'Actual cost'
                : 'Est. cost'}
              : <EstimatedGasCost actor={actor} intent={transaction.intent} />
            </p>
            {transaction.steps && transaction.steps.length > 0 && (
              <ul className="mt-3 flex flex-col gap-1 pb-4 text-p">
                {transaction.steps.map((step) => (
                  <li key={step} className="flex items-center gap-1.5">
                    <ArrowRight className="size-3 shrink-0" />
                    {step}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </>
  )
}
