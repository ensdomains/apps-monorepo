declare const pgTable: (name: string, cols: Record<string, unknown>) => unknown
declare const text: (n: string) => any
declare const jsonb: (n: string) => any
declare const uuid: (n: string) => any
type AnyChannelData = { channel: string }
type PersonalNotificationKind = 'expiry' | 'renewal'

export const notifications = pgTable('notifications', {
  id: uuid('id').primaryKey(),

  data: jsonb('data').notNull(), // expect: jsonb-needs-type

  payload: jsonb('payload') // expect: jsonb-needs-type
    .notNull()
    .default({}),

  channelData: jsonb('channel_data').$type<AnyChannelData>().notNull(),

  broadcastPayload: jsonb('broadcast_payload')
    .$type<AnyChannelData>()
    .notNull(),
  // A text column under a closed-set name needs .$type<>() or an enum option; under any
  // other name, telling "enum-like" from free text needs the schema's meaning
  kind: text('kind').notNull(), // expect: jsonb-needs-type
  status: text('status'), // expect: jsonb-needs-type
  mode: text('mode', { enum: ['light', 'dark'] }).notNull(),
  status_reason: text('status_reason'),

  kindTyped: text('kind_typed').$type<PersonalNotificationKind>().notNull(),
  displayName: text('display_name')
})

declare const schema: {
  pgTable: (
    name: string,
    columns: (t: { jsonb: typeof jsonb; text: typeof text }) => Record<string, unknown>,
  ) => unknown
}

export const events = schema.pgTable('events', (t) => ({
  data: t.jsonb('data').notNull(), // expect: jsonb-needs-type
  stage: t.text('stage').notNull(), // expect: jsonb-needs-type
  typed: t.jsonb('typed').$type<AnyChannelData>().notNull(),
  role: t.text('role').$type<PersonalNotificationKind>(),
  label: t.text('label'),
}))

// Outside a pgTable(...) call a receiver's text(...) or jsonb(...) is no column
declare const node: { text: (tag: string) => string; jsonb: (tag: string) => string }
export const heading = () => ({ type: node.text('h1') })
export const block = () => ({ data: node.jsonb('p'), status: text('draft') })
