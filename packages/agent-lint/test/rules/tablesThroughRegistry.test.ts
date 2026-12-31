import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { tablesThroughRegistry } from '../../rules/tablesThroughRegistry.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

/**
 * A worker laid out like the API worker, with a small drizzle-orm of its own
 * in node_modules: a table is a `PgTable`, an enum and a `relations()` value
 * are not.
 */
const PROJECT_FILES: Readonly<Record<string, string>> = {
  'package.json': JSON.stringify({
    name: 'worker',
    imports: { '#*': './src/*' },
  }),
  'tsconfig.json': JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      lib: ['ES2022'],
      types: [],
      strict: true,
      skipLibCheck: true,
      noEmit: true,
      allowImportingTsExtensions: true,
    },
    include: ['src'],
  }),
  'node_modules/drizzle-orm/package.json': JSON.stringify({
    name: 'drizzle-orm',
    exports: {
      '.': { types: './index.d.ts' },
      './pg-core': { types: './pg-core/index.d.ts' },
    },
  }),
  'node_modules/drizzle-orm/index.d.ts': [
    'export declare class Relations<T = unknown> { private readonly table: T }',
    'export declare const relations: <T>(table: T, config: () => object) => Relations<T>',
    '',
  ].join('\n'),
  'node_modules/drizzle-orm/pg-core/index.d.ts': [
    'export type TableConfig = { readonly name: string; readonly columns: object }',
    'export declare class PgTable<T extends TableConfig = TableConfig> {',
    '  private readonly config: T',
    "  readonly _: { readonly name: T['name'] }",
    '}',
    'export type AnyPgTable = PgTable',
    "export type PgTableWithColumns<T extends TableConfig> = PgTable<T> & T['columns']",
    'export declare const pgTable: <N extends string, C extends object>(name: N, columns: C) => PgTableWithColumns<{ name: N; columns: C }>',
    'export declare class PgEnum<V extends ReadonlyArray<string>> { readonly enumValues: V }',
    'export declare const pgEnum: <const V extends ReadonlyArray<string>>(name: string, values: V) => PgEnum<V>',
    "export declare const text: (name: string) => { readonly kind: 'text' }",
    '',
  ].join('\n'),
  'src/core/database/schema/auth.ts': [
    "import { relations } from 'drizzle-orm'",
    "import { pgTable, text } from 'drizzle-orm/pg-core'",
    "export const shelves = pgTable('shelves', { address: text('address') })",
    'export const shelvesRelations = relations(shelves, () => ({}))',
    'export default shelves',
    '',
  ].join('\n'),
  'src/core/database/schema/favorites.ts': [
    "import { pgTable, text } from 'drizzle-orm/pg-core'",
    "export const favorites = pgTable('favorites', { user_id: text('user_id') })",
    '',
  ].join('\n'),
  'src/core/database/schema/notifications.ts': [
    "import { pgEnum, pgTable, text } from 'drizzle-orm/pg-core'",
    "export const deliveryStatus = pgEnum('delivery_status', ['sent', 'failed'])",
    "export type DeliveryStatus = 'sent' | 'failed'",
    'export const isFinal = (status: DeliveryStatus): boolean => status !== "sent"',
    "export const deliveries = pgTable('deliveries', { status: text('status') })",
    '',
  ].join('\n'),
  'src/core/database/schema/enums.ts': [
    "import { pgEnum } from 'drizzle-orm/pg-core'",
    "export const channel = pgEnum('channel', ['email', 'push'])",
    '',
  ].join('\n'),
  'src/core/database/schema/index.ts': [
    "export * from './auth.ts'",
    "export * from './favorites.ts'",
    "export * from './notifications.ts'",
    "export * from './enums.ts'",
    '',
  ].join('\n'),
  'src/core/database/index.ts': [
    "import type { AnyPgTable } from 'drizzle-orm/pg-core'",
    "import * as schema from './schema/index.ts'",
    'export const TABLE: {',
    '  [K in keyof typeof schema as (typeof schema)[K] extends AnyPgTable ? K : never]: (typeof schema)[K]',
    '} = schema',
    "export * as schema from './schema/index.ts'",
    'export declare const db: { readonly query: { readonly shelves: { findFirst(): Promise<unknown> } } }',
    '',
  ].join('\n'),
  // A table of the schema folder that the index leaves out, so the registry lacks it.
  'src/core/database/schema/hidden.ts': [
    "import { pgTable, text } from 'drizzle-orm/pg-core'",
    "export const hidden = pgTable('hidden', { name: text('name') })",
    '',
  ].join('\n'),
  // A table declared outside the schema folder.
  'src/services/rows.ts': [
    "import { pgTable, text } from 'drizzle-orm/pg-core'",
    "export const scratchRows = pgTable('rows', { name: text('name') })",
    '',
  ].join('\n'),
  // Another package, one with the same layout and one without.
  'other/package.json': JSON.stringify({ name: 'other' }),
  'other/src/core/database/schema/things.ts': [
    "import { pgTable, text } from 'drizzle-orm/pg-core'",
    "export const things = pgTable('things', { name: text('name') })",
    '',
  ].join('\n'),
  // The same layout in another package, re-exporting a table of this one.
  'other/src/core/database/schema/shared.ts':
    "export { shelves } from '../../../../../src/core/database/schema/auth.ts'\n",
  'other/src/schema/items.ts': [
    "import { pgTable, text } from 'drizzle-orm/pg-core'",
    "export const items = pgTable('items', { name: text('name') })",
    '',
  ].join('\n'),
  'src/services/tables.ts':
    "export { favorites } from '#core/database/schema/favorites.js'\n",
  'src/core/database/schema/more.ts': '',
  'src/services/file.ts': '',
}

const project = realpathSync(
  mkdtempSync(join(tmpdir(), 'tables-through-registry-')),
)
for (const [path, text] of Object.entries(PROJECT_FILES)) {
  mkdirSync(dirname(join(project, path)), { recursive: true })
  writeFileSync(join(project, path), text)
}
afterAll(() => rmSync(project, { recursive: true, force: true }))

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: { projectService: true, tsconfigRootDir: project },
  },
})

const filename = join(project, 'src/services/file.ts')

/** A case in a service file of the worker, outside the database folder. */
const inService = (code: string) => ({ code, filename })

const anyModule = [{ registryTablesFromAnyModule: true }] as const

const imported = (name: string) => ({
  messageId: 'imported' as const,
  data: { name },
})

const PASSING: ReadonlyArray<string> = [
  "import { TABLE } from '#core/database/index.js'\nexport const column = TABLE.shelves",
  "import { schema } from '#core/database/index.js'\nexport const column = schema.favorites",
  "import type { DeliveryStatus } from '#core/database/schema/notifications.js'\nexport const status: DeliveryStatus = 'sent'",
  "import { type DeliveryStatus } from '#core/database/schema/notifications.js'\nexport const status: DeliveryStatus = 'sent'",
  "import type { shelves } from '#core/database/schema/auth.js'\nexport type Shelves = typeof shelves",
  // An enum, a helper and a relations() value are not tables.
  "import { deliveryStatus, isFinal } from '#core/database/schema/notifications.js'\nexport const values = [deliveryStatus, isFinal]",
  "import { shelvesRelations } from '#core/database/schema/auth.js'\nexport const value = shelvesRelations",
  // A file of the schema folder that holds no table.
  "import * as enums from '#core/database/schema/enums.js'\nexport const value = enums",
  // The schema namespace itself.
  "import * as schema from '#core/database/schema/index.js'\nexport const column = schema.shelves",
  "import { schema } from '#core/database/index.js'\nconst { shelves } = schema\nexport const column = shelves",
  "import { db } from '#core/database/index.js'\nexport const user = db.query.shelves.findFirst()",
  // Tables the registry does not carry: no `TABLE.<name>` exists for them.
  "import { hidden } from '#core/database/schema/hidden.js'\nexport const column = hidden",
  "import * as hiddenSchema from '#core/database/schema/hidden.js'\nexport const column = hiddenSchema",
  "import { scratchRows } from './rows.ts'\nexport const column = scratchRows",
  "import { things } from '../../other/src/core/database/schema/things.ts'\nexport const column = things",
  "import * as otherSchema from '../../other/src/core/database/schema/things.ts'\nexport const column = otherSchema",
  "import { items } from '../../other/src/schema/items.ts'\nexport const column = items",
]

ruleTester.run('tables-through-registry', tablesThroughRegistry, {
  valid: [
    ...PASSING.map(inService),
    ...PASSING.map((code) => ({ ...inService(code), options: anyModule })),
    // By default, a table named from the schema's index or re-exported by
    // another module is not reported: neither is one table's own file.
    inService(
      "import { shelves } from '#core/database/schema/index.js'\nexport const column = shelves",
    ),
    inService(
      "import { shelves } from '../core/database/schema/index.ts'\nexport const column = shelves",
    ),
    inService(
      "import { favorites } from './tables.ts'\nexport const column = favorites",
    ),
    // Only this package's own schema folder counts as the file of a table.
    inService(
      "import { shelves } from '../../other/src/core/database/schema/shared.ts'\nexport const column = shelves",
    ),
    {
      // The files of the database folder import tables directly.
      code: "import { shelves } from './auth.ts'\nexport const owner = shelves",
      filename: join(project, 'src/core/database/schema/more.ts'),
    },
  ],
  invalid: [
    {
      ...inService(
        "import { favorites } from '#core/database/schema/favorites.js'\nexport const column = favorites",
      ),
      errors: [imported('favorites')],
    },
    {
      ...inService(
        "import { shelves as people, shelvesRelations } from '../core/database/schema/auth.ts'\nexport const columns = [people, shelvesRelations]",
      ),
      errors: [imported('shelves')],
    },
    {
      ...inService(
        "import owner from '#core/database/schema/auth.js'\nexport const column = owner",
      ),
      errors: [imported('shelves')],
    },
    {
      ...inService(
        "import { deliveries, type DeliveryStatus } from '#core/database/schema/notifications.js'\nexport const status: DeliveryStatus = 'sent'\nexport const column = deliveries",
      ),
      errors: [imported('deliveries')],
    },
    {
      ...inService(
        "import * as notifications from '#core/database/schema/notifications.js'\nexport const column = notifications",
      ),
      errors: [{ messageId: 'file' as const, data: { name: 'deliveries' } }],
    },
    {
      ...inService(
        "import { favorites } from '#core/database/schema/favorites.js'\nexport const column = favorites",
      ),
      options: anyModule,
      errors: [imported('favorites')],
    },
    // With registryTablesFromAnyModule, a registry table named from the
    // schema's index, or from a module that re-exports it.
    {
      ...inService(
        "import { shelves } from '#core/database/schema/index.js'\nexport const column = shelves",
      ),
      options: anyModule,
      errors: [imported('shelves')],
    },
    {
      ...inService(
        "import { favorites } from './tables.ts'\nexport const column = favorites",
      ),
      options: anyModule,
      errors: [imported('favorites')],
    },
    {
      ...inService(
        "import { shelves } from '../../other/src/core/database/schema/shared.ts'\nexport const column = shelves",
      ),
      options: anyModule,
      errors: [imported('shelves')],
    },
  ],
})
