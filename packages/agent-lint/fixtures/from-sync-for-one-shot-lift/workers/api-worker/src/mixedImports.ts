import { Result } from 'neverthrow'
import { fromThrowable } from './lift'

declare const decode: (value: string) => string
declare const toError: (cause: unknown) => Error

export const parsed = Result.fromThrowable(decode, toError)('0x') // expect: from-sync-for-one-shot-lift
// Passes: this fromThrowable is not neverthrow's.
export const decoded = fromThrowable(decode, toError)('0x')
