declare const v: {
  readonly union: (items: ReadonlyArray<unknown>) => unknown
  readonly literal: (value: string) => unknown
  readonly string: () => unknown
  readonly optional: (schema: unknown) => unknown
  readonly object: (entries: Readonly<Record<string, unknown>>) => unknown
}

// A vendor's webhook payload: its open-valued fields stay strings.
export const VendorEvent = v.object({
  type: v.optional(v.string()),
  status: v.string(),
  // A union of literals is still flagged here.
  event: v.union([v.literal('bounce'), v.literal('dropped')]), // expect: picklist-over-literal-union
})
