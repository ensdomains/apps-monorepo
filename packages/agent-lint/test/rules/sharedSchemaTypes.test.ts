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
import { sharedSchemaTypes } from '../../rules/sharedSchemaTypes.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

/**
 * A project with its own copy of @ens-apps/shared-schema in node_modules, so
 * the rule resolves the package the way it does in the worker: through its
 * package.json exports.
 */
const PROJECT_FILES: Readonly<Record<string, string>> = {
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
    },
    include: ['file.ts'],
  }),
  'file.ts': '',
  'node_modules/@ens-apps/shared-schema/package.json': JSON.stringify({
    name: '@ens-apps/shared-schema',
    exports: {
      '.': './src/index.ts',
      './notifications': './src/notifications/index.ts',
    },
  }),
  'node_modules/@ens-apps/shared-schema/src/index.ts':
    "export * from './notifications'\nexport type TransactionStatus = 'pending' | 'success' | 'error'\n",
  'node_modules/@ens-apps/shared-schema/src/notifications/index.ts': [
    "export { channelDefinitions, type ChannelType } from './channels'",
    "export type AnyChannelData = { readonly kind: 'email' } | { readonly kind: 'push'; readonly auth: string }",
    'export type Enabled = boolean',
    '',
  ].join('\n'),
  'node_modules/@ens-apps/shared-schema/src/notifications/channels.ts': [
    'export const channelDefinitions = { email: 1, telegram: 2, push: 3 } as const',
    'export type ChannelType = keyof typeof channelDefinitions',
    '',
  ].join('\n'),
}

const project = realpathSync(
  mkdtempSync(join(tmpdir(), 'shared-schema-types-')),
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

const columns = `
import type { AnyChannelData, ChannelType } from '@ens-apps/shared-schema/notifications'
declare const text: (name: string) => { $type<T>(): T }
declare const jsonb: (name: string) => { $type<T>(): T }
`

const respelled = (name: string) => ({
  messageId: 'respelled' as const,
  data: { name },
})

ruleTester.run('shared-schema-types', sharedSchemaTypes, {
  valid: [
    `${columns} export const channel = text('channel').$type<ChannelType>()`,
    `${columns} export const data = jsonb('data').$type<AnyChannelData>()`,
    // A local name for the imported union.
    `${columns} type Channel = ChannelType; export const channel = text('channel').$type<Channel>()`,
    // A status no shared union holds may live next to its table.
    `${columns} export const status = text('status').$type<'verified' | 'disabled'>()`,
    `${columns} type UserChannelStatus = 'verified' | 'disabled'; export const status = text('status').$type<UserChannelStatus>()`,
    // A subset or a superset is a different type.
    `${columns} export const channel = text('channel').$type<'email' | 'push'>()`,
    `${columns} export const channel = text('channel').$type<'email' | 'push' | 'telegram' | 'sms'>()`,
    // Not a union.
    `${columns} export const name = text('name').$type<string>()`,
    `${columns} export const flag = text('flag').$type<boolean>()`,
    // Not a $type call.
    `${columns} declare const other: { cast<T>(): T }; export const value = other.cast<'email' | 'push' | 'telegram'>()`,
  ],
  invalid: [
    {
      code: `${columns} export const channel = text('channel').$type<'email' | 'push' | 'telegram'>()`,
      errors: [respelled('ChannelType')],
    },
    {
      // A local copy of the union, as the delivery table writes it.
      code: `${columns} type DeliveryChannel = 'email' | 'push' | 'telegram'; export const channel = text('channel').$type<DeliveryChannel>()`,
      errors: [respelled('ChannelType')],
    },
    {
      // Exported from the package root only; the file never imports it.
      code: `${columns} export const status = text('status').$type<'error' | 'pending' | 'success'>()`,
      errors: [respelled('TransactionStatus')],
    },
    {
      code: `${columns} export const data = jsonb('data').$type<{ readonly kind: 'push'; readonly auth: string } | { readonly kind: 'email' }>()`,
      errors: [respelled('AnyChannelData')],
    },
  ],
})
