declare const TaggedError: <Tag extends string>(
  tag: Tag,
) => new <Args extends Record<string, unknown>>(args: Readonly<Args>) => Readonly<Args>
declare class DataError<Args extends Record<string, unknown>> {
  constructor(args: Readonly<Args>)
}
declare const OtherFactory: (tag: string) => new <Args>(args: Args) => Args

// The payload of TaggedError(…) or DataError: the factory makes each field readonly already.
export class ReadBalanceError extends TaggedError('ReadBalanceError')<{ cause: unknown }> {}
export class CropError extends TaggedError(
  'CropError',
)<{
  message: string
  maxBytes: number
}> {}
export class ParseError extends DataError<{ field: string }> {}
export const failed = new DataError<{ value: string }>({ value: 'x' })
export const FetchError = TaggedError('FetchError')<{
  cause: unknown
}>
// Without a class too, a nested field and an array field of the payload are still asked.
export const DeepFetchError = TaggedError('DeepFetchError')<{
  details: { code: number } // expect: readonly-members
  urls: string[] // expect: readonly-members
}>
// A field nested deeper in the payload, or of another factory's payload, is still asked.
export class DeepError extends TaggedError('DeepError')<{
  details: { code: number } // expect: readonly-members
}> {}
export class OtherError extends OtherFactory('OtherError')<{ cause: unknown }> {} // expect: readonly-members
// The payload's array field is readonly through the factory, its array is not: still asked.
export class ListError extends TaggedError('ListError')<{ names: string[] }> {} // expect: readonly-members

// The type after `satisfies` on an `as const` value only checks it.
export const labels = {
  set: { title: 'Set', action: 'Save' },
} as const satisfies Record<string, { title: string; action: string }>
// Without `as const`, the same type is still asked.
export const plainLabels = {
  set: { title: 'Set' },
} satisfies Record<string, { title: string }> // expect: readonly-members
// A function's parameter in the checking type is not reached by `as const`: still asked.
export const jobs = {
  name: (job) => job.id,
} as const satisfies Record<string, (job: { id: string }) => string> // expect: readonly-members
export const runners = {
  run: (job) => job.id,
} as const satisfies {
  run(job: { id: string }): string // expect: readonly-members
}
export const counters = {
  count: (jobs) => jobs.ids.length,
} as const satisfies Record<string, (jobs: { ids: string[] }) => number> // expect: readonly-members
// A cast inside the `as const` value is not the checking type: still asked.
export const castInside = {
  read: (input: unknown) => (input as { kind: string }).kind, // expect: readonly-members
} as const satisfies Record<string, unknown>

// The one field of a ref stand-in, `{ current: T }`, is written by design.
export const refs = { slots: [] as { current: unknown }[] }
export const hold = (ref: { current: number }) => ref
// A field named `current` beside others is not a ref: still asked.
export const progress = (step: {
  current: number // expect: readonly-members
  total: number // expect: readonly-members
}) => step.total
