import { fromThrowable, Result, ResultAsync } from 'neverthrow'

declare const decode: (value: string) => string
declare const normalize: (name: string) => string
declare const load: () => Promise<string>
declare const toError: (cause: unknown) => Error

export const decoded = fromThrowable(() => decode('0x'), toError)() // expect: from-sync-for-one-shot-lift
export const normalized = Result.fromThrowable(normalize, toError)('a.eth') // expect: from-sync-for-one-shot-lift
export const split = fromThrowable( // expect: from-sync-for-one-shot-lift
  () => decode('0x'),
  toError,
)().unwrapOr('')

// Passes: a one-shot with no error mapper, on one line or several.
export const unmapped = fromThrowable(() => decode('0x'))().isOk()
export const unmappedMember = Result.fromThrowable(normalize)('a.eth')
export const unmappedSplit = fromThrowable(() =>
  decode('0x'),
)().unwrapOr('')

// Passes: a stored wrapper called later, a wrapper passed on, and the async form.
const safeDecode = fromThrowable(decode, toError)
export const stored = safeDecode('0x')
export const passed = ['0x'].map(fromThrowable(decode, toError))
export const loaded = ResultAsync.fromThrowable(load, toError)()
