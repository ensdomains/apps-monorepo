import { Hourglass } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useWaitRemaining } from '../hooks/useWaitRemaining'

type TransactionWaitCountdownProps = {
  /** Unix ms timestamp at which the wait ends */
  readonly waitUntil: number
  readonly className?: string
}

/**
 * Renders a countdown that ticks every second and disappears once the
 * deadline is reached. Used to surface the registration commit-reveal
 * cooldown so the user knows the modal is waiting on-chain timing rather
 * than being stuck.
 */
export const TransactionWaitCountdown = ({
  waitUntil,
  className,
}: TransactionWaitCountdownProps) => {
  const remainingMs = useWaitRemaining(waitUntil)

  if (remainingMs <= 0) return null

  const seconds = Math.ceil(remainingMs / 1000)
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 text-muted-foreground text-small',
        className,
      )}
    >
      <Hourglass className="size-3 animate-spin" />
      Ready in {seconds}s
    </span>
  )
}
