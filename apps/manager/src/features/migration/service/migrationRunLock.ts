import type { Address } from 'viem'

/** Holds the wallet's upgrade for this tab until `signal` aborts; reports false if another tab has it. */
export const holdMigrationRunLock = (params: {
  readonly owner: Address | undefined
  readonly locks: LockManager | undefined
  readonly signal: AbortSignal
  readonly onResult: (isAcquired: boolean) => void
}): void => {
  const { owner, locks, signal, onResult } = params
  // Without Web Locks the upgrade runs unguarded, as it did before.
  if (!locks || !owner) {
    onResult(true)
    return
  }
  locks
    .request(
      `ens:migration-run:${owner.toLowerCase()}`,
      { mode: 'exclusive', ifAvailable: true },
      (lock) => {
        onResult(lock !== null)
        if (!lock || signal.aborted) return undefined
        return new Promise<void>((release) =>
          signal.addEventListener('abort', () => release(), { once: true }),
        )
      },
    )
    .catch(() => onResult(true))
}
