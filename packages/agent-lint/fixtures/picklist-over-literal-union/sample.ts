declare const v: {
  readonly union: (items: ReadonlyArray<unknown>, message?: unknown) => unknown
  readonly literal: (value: string | boolean | null) => unknown
  readonly string: (message?: string) => unknown
  readonly picklist: (values: ReadonlyArray<string>) => unknown
  readonly object: (entries: Readonly<Record<string, unknown>>) => unknown
  readonly strictObject: (entries: Readonly<Record<string, unknown>>) => unknown
  readonly optional: (schema: unknown) => unknown
  readonly nullable: (schema: unknown) => unknown
  readonly pipe: (...schemas: ReadonlyArray<unknown>) => unknown
  readonly minLength: (length: number) => unknown
  readonly email: () => unknown
}
export const a = v.union([v.literal('a'), v.literal('b')]) // expect: picklist-over-literal-union
export const b = v.picklist(['a', 'b'])
export const c = v.union([v.literal('a'), v.string()])
export const d = v.union([v.literal(true), v.literal(false)])

// A union of literals with a message argument: flagged.
export const kind = v.union([v.literal('a'), v.literal('b')], 'pick one') // expect: picklist-over-literal-union
export const mode = v.union([v.literal('light'), v.literal('dark')], () => 'bad mode') // expect: picklist-over-literal-union

// A bare string under a key that names a closed set: flagged.
export const Transaction = v.object({
  status: v.string(), // expect: picklist-over-literal-union
  operation: v.optional(v.string()), // expect: picklist-over-literal-union
  'stage': v.nullable(v.string()), // expect: picklist-over-literal-union
  role: v.pipe(v.string(), v.minLength(1)), // expect: picklist-over-literal-union
  name: v.string(),
  email: v.pipe(v.string(), v.email()),
})
export const Channel = v.strictObject({
  channel: v.string('channel is required'), // expect: picklist-over-literal-union
  type: v.picklist(['email', 'telegram']),
})

// The same key outside a valibot object schema is not a schema: allowed.
export const payload = { status: v.string() }
