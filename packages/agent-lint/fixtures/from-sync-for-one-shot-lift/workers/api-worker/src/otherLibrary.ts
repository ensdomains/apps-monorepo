import { ok } from 'neverthrow'
import { fromThrowable } from './lift'
import { Result } from './result'

declare const decode: (value: string) => string

// Passes: these names are not neverthrow's.
export const decoded = fromThrowable(decode)('0x')
export const parsed = Result.fromThrowable(decode)('0x')
export const plain = ok(decoded)
