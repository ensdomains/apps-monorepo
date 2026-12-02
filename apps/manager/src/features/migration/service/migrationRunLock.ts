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
  const request = (canRetry: boolean): void => {
    locks
      .request(
        `ens:migration-run:${owner.toLowerCase()}`,
        { mode: 'exclusive', ifAvailable: true },
        (lock) => {
          // A lock this tab just let go of frees a tick later, so look once more before refusing.
          if (!lock && canRetry) {
            setTimeout(() => request(false), 0)
            return undefined
          }
          onResult(lock !== null)
          if (!lock || signal.aborted) return undefined
          return new Promise<void>((release) =>
            signal.addEventListener('abort', () => release(), { once: true }),
          )
        },
      )
      .catch((error: unknown) => {
        // Fails open on purpose, but says so, so a broken lock shows up in QA.
        console.warn('Migration run lock failed; running unguarded:', error)
        onResult(true)
      })
  }
  request(true)
}
