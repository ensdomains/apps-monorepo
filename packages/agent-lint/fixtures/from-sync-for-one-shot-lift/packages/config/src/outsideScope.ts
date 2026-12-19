import { fromThrowable } from 'neverthrow'

declare const decode: (value: string) => string

// Passes: this package cannot import fromSync.
export const decoded = fromThrowable(() => decode('0x'))()
