import { fromThrowable } from 'neverthrow'

declare const decode: (value: string) => string

// Passes: tests are left out.
export const decoded = fromThrowable(() => decode('0x'))()
