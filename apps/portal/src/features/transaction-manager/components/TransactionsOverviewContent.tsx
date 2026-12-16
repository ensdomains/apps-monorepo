import type { TransactionMachineActor } from '@ens-apps/transaction-manager'
import { formatGasEth } from '@ens-apps/utils/formatGasEth'
import { useQuery } from '@tanstack/react-query'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  InfoIcon,
  PlayCircle,
  XCircle,
} from 'lucide-react'
import { Fragment } from 'react'
import { match } from 'ts-pattern'
import { useChainId, useConnection } from 'wagmi'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DialogTitle } from '@/components/ui/dialog'
import { MessageCard } from '@/components/ui/message-card'
import { getIsSafeWalletQueryOptions } from '@/features/wallet/safe'
import { cn } from '@/lib/utils'
import { wagmiConfig } from '@/lib/wagmi'
import type { ActiveTransactionState } from '../hooks/useActiveTransactionState'
import { useFlowGasAffordability } from '../hooks/useFlowGasAffordability'
import type { Transaction, TransactionModalContentState } from '../types'
import { getActiveTransaction } from '../utils/getActiveTransaction'
import { getStatus } from '../utils/getStatus'
import { getStepTxUrl } from '../utils/getStepTxUrl'
import { shouldShowWaitCountdown } from '../utils/shouldShowWaitCountdown'
import { EstimatedGasCost } from './EstimatedGasCost'
import { TransactionWaitCountdown } from './TransactionWaitCountdown'

type TransactionsOverviewContentProps = {
  readonly transactions: readonly Transaction[]
  readonly txState: ActiveTransactionState | undefined
  readonly activeTransactionsMap: Map<string, TransactionMachineActor>
  readonly setTransactionModalContentState: (
    state: TransactionModalContentState,
  ) => void
}

export const TransactionsOverviewContent = ({
  transactions,
  txState,
  activeTransactionsMap,
  setTransactionModalContentState,
}: TransactionsOverviewContentProps) => {
  const chainId = useChainId()
  const { connector, address } = useConnection()
  const { data: isSafeWallet = false } = useQuery(
    getIsSafeWalletQueryOptions({ connector, address }),
  )

  // Every step here is EOA-paid, so a wallet that covers the first one but not
  // the rest strands the user mid-flow. Checked across the remaining steps
  // rather than per step, and before the wallet is ever asked.
  const gasAffordability = useFlowGasAffordability({
    transactions,
    activeTransactionsMap,
  })

  const activeTransaction = getActiveTransaction(transactions, txState)
  const activeIndex = transactions.findIndex(
    (t) => t.id === activeTransaction.id,
  )
  const hasNextTransaction =
    activeIndex >= 0 && activeIndex < transactions.length - 1

  const transactionStatus = getStatus(
    activeTransaction.id,
    activeTransactionsMap,
  )

  return (
    <>
      <DialogTitle className="sr-only">Transaction overview</DialogTitle>
      {match(gasAffordability)
        .with({ status: 'short' }, (shortfall) => (
          <MessageCard
            variant="warning"
            icon={<AlertTriangle className="size-6" />}
            title="Not enough ETH for gas"
            className="mb-2"
            description={`These steps need about ${formatGasEth(shortfall.requiredWei)} ETH in gas and your wallet holds ${formatGasEth(shortfall.balanceWei)} ETH. Top up before you start, or the flow will stop partway.`}
          />
        ))
        .otherwise(() => null)}
      <div className="min-w-0 space-y-2">
        {transactions.map((transaction) => {
          const activeTxSnapshot = activeTransactionsMap
            .get(transaction.id)
            ?.getSnapshot()
          const status = getStatus(transaction.id, activeTransactionsMap)

          const blockExplorerTxUrl = getStepTxUrl({
            chains: wagmiConfig.chains,
            chainId,
            hash: activeTxSnapshot?.context?.hash,
            status,
            isSafeWallet,
          })

          return (
            // biome-ignore lint/a11y/useSemanticElements: div required - contains nested Button, cannot use button
            <div
              key={transaction.id}
              role="button"
              tabIndex={0}
              className={cn(
                'flex min-w-0 flex-col gap-4 rounded-sm border p-4',
                'cursor-pointer border-border text-foreground',
              )}
              onClick={() =>
                setTransactionModalContentState({
                  type: 'state',
                  transactionId: transaction.id,
                })
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  setTransactionModalContentState({
                    type: 'state',
                    transactionId: transaction.id,
                  })
                }
              }}
            >
              <div className="flex min-w-0 flex-col gap-2">
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <h4 className="truncate font-medium text-base text-foreground">
                      {transaction.title}
                    </h4>
                    {shouldShowWaitCountdown(
                      transaction,
                      activeTransactionsMap,
                    ) && transaction.waitUntil ? (
                      <TransactionWaitCountdown
                        waitUntil={transaction.waitUntil}
                      />
                    ) : null}
                    {match(status)
                      .with(undefined, () => (
                        <Badge variant="ghost" className="font-normal">
                          <PlayCircle className="mr-0.5 size-3" /> Not Started
                        </Badge>
                      ))
                      .with('success', () =>
                        blockExplorerTxUrl ? (
                          <Badge
                            variant="success"
                            className="cursor-pointer font-normal hover:opacity-90"
                            asChild
                          >
                            <a
                              href={blockExplorerTxUrl}
                              target="_blank"
                              rel="noreferrer noopener"
                              onClick={(e) => e.stopPropagation()}
                              onKeyDown={(e) => e.stopPropagation()}
                              className="inline-flex"
                            >
                              <CheckCircle2 className="mr-0.5 size-3" /> Done
                              <ExternalLink className="size-3" />
                            </a>
                          </Badge>
                        ) : (
                          <Badge variant="success" className="font-normal">
                            <CheckCircle2 className="mr-0.5 size-3" /> Done
                          </Badge>
                        ),
                      )
                      .with('error', () => (
                        <Badge variant="destructive" className="font-normal">
                          <XCircle className="mr-0.5 size-3" /> Failed
                        </Badge>
                      ))
                      .otherwise(() => (
                        <Badge variant="warning" className="font-normal">
                          <PlayCircle className="mr-0.5 size-3" /> In Progress
                        </Badge>
                      ))}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation()
                      e.preventDefault()
                      setTransactionModalContentState({
                        type: 'info',
                        transactionId: transaction.id,
                      })
                    }}
                  >
                    <InfoIcon className="size-4" />
                    <ArrowRight className="size-4" />
                  </Button>
                </div>
                <dl className="grid grid-cols-2 place-items-start gap-1">
                  {transaction.details?.map(({ label, value }) => (
                    <Fragment key={label}>
                      <dt className="font-medium text-p">{label}</dt>
                      <dd className="break-all font-mono text-p">{value}</dd>
                    </Fragment>
                  ))}
                  <dt className="font-medium text-p">
                    {status === 'success' ? 'Actual Cost' : 'Est. Cost'}
                  </dt>
                  <dd className="text-p">
                    <EstimatedGasCost
                      actor={activeTransactionsMap.get(transaction.id)}
                      intent={transaction.intent}
                    />
                  </dd>
                </dl>
              </div>
            </div>
          )
        })}
      </div>
      <Button
        className="mb-0 w-full"
        variant="default"
        onClick={() => {
          if (transactionStatus === 'success' && !hasNextTransaction) {
            activeTransaction.onDone()
            return
          }

          setTransactionModalContentState({
            type: 'state',
            transactionId: activeTransaction.id,
          })
        }}
      >
        {match(transactionStatus)
          .with(undefined, () => 'Start')
          .with('success', () => (hasNextTransaction ? 'Next' : 'Done'))
          .with('error', () => 'Retry')
          .otherwise(() => 'Next')}
      </Button>
    </>
  )
}
