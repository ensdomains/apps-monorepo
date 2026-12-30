// Contracts another package of ours declares and calls itself.
import type { Result } from 'neverthrow'

export interface CheckError {
  readonly _tag: 'CheckError'
}

export interface FundingSource {
  readonly ensureAllowance: (amount: bigint) => Promise<void>
  readonly check: () => Promise<Result<bigint, CheckError>>
}

export interface Loader<T> {
  readonly load: () => Promise<T>
}
