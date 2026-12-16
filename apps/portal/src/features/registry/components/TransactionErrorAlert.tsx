import { AlertCircle } from 'lucide-react'
import type { ReactElement } from 'react'
import type { Hash } from 'viem'
import { CopyableRecord } from '@/components/CopyableRecord'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { useBlockExplorerTxUrl } from '@/utils/blockExplorer/useBlockExplorerUrl'

interface TransactionErrorAlertProps {
  readonly title: string
  readonly titleClassName?: string
  readonly summary: string
  readonly details?: string
  readonly txHash?: Hash
  readonly txHashLabel?: string
  readonly showIcon?: boolean
  readonly chainId?: number
}

export const TransactionErrorAlert = ({
  title,
  titleClassName,
  summary,
  details,
  txHash,
  txHashLabel = 'Tx hash:',
  showIcon = true,
  chainId,
}: TransactionErrorAlertProps): ReactElement => {
  const txUrl = useBlockExplorerTxUrl(txHash, chainId)
  return (
    <Alert variant="destructive" className="max-w-full">
      {showIcon && <AlertCircle />}
      <AlertTitle className={titleClassName}>{title}</AlertTitle>
      <AlertDescription className="overflow-wrap-anywhere max-w-full whitespace-normal break-all">
        <div className="flex flex-col gap-2">
          <span>{summary}</span>
          {details && (
            <details className="text-muted-foreground text-small">
              <summary className="cursor-pointer">Show details</summary>
              <pre className="wrap-break-word max-h-48 overflow-auto whitespace-pre-wrap">
                {details}
              </pre>
            </details>
          )}
          {txHash && (
            <div className="flex flex-col gap-1">
              <span className="text-muted-foreground text-small">
                {txHashLabel}
              </span>
              <CopyableRecord
                value={txHash}
                href={txUrl}
                className="text-small"
                truncate={false}
              />
            </div>
          )}
        </div>
      </AlertDescription>
    </Alert>
  )
}
