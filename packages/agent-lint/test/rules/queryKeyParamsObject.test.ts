import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { queryKeyParamsObject } from '../../rules/queryKeyParamsObject.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      projectService: true,
      tsconfigRootDir: join(import.meta.dirname, '../rule-fixtures'),
    },
  },
})

const IMPORT =
  "import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'\n"

/** A module that calls the factory with `typeArguments`, after `declarations`. */
const keyWith = (typeArguments: string, declarations = ''): string =>
  `${IMPORT}${declarations}export const recordsKey = createQueryKey<${typeArguments}>('records')\n`

/** A template literal type, such as viem's Address: `prefix` and then any string. */
const templateLiteralType = (prefix: string): string =>
  `\`${prefix}\${string}\``

const reported = (code: string) => ({
  code,
  errors: [{ messageId: 'positional' as const }],
})

ruleTester.run('query-key-params-object: object params', queryKeyParamsObject, {
  valid: [
    `${IMPORT}export const recordsKey = createQueryKey('records')`,
    keyWith("'records'"),
    keyWith("'records', void"),
    keyWith("'records', { readonly name: string } | undefined"),
    keyWith("'records', { readonly name: string } | void"),
    keyWith("'records', { readonly name: string }"),
    keyWith(
      "'records', RecordsParams",
      'type RecordsParams = { readonly name: string; readonly coin: number }\n',
    ),
    keyWith(
      "'records', RecordsParams",
      'interface RecordsParams { readonly name: string }\n',
    ),
    keyWith("'records', object"),
    keyWith("'records', Record<string, unknown>"),
    keyWith("'records', Record<never, never>"),
    keyWith(
      "'records', NameParams & { readonly only?: 'count' | 'label' }",
      'type NameParams = { readonly name: string }\n',
    ),
    keyWith("'records', any"),
    keyWith("'records', unknown"),
    keyWith("'records', never"),
    // A type parameter of an enclosing generic, whatever its constraint.
    `${IMPORT}export const keyFor = <TParams extends string>(key: 'records') => createQueryKey<'records', TParams>(key)`,
    // Fields that hold single values, arrays and tuples are named fields.
    keyWith(
      `'records', { readonly names: ReadonlyArray<string>; readonly pair: readonly [string, number]; readonly address: \`0x\${string}\` }`,
    ),
    // Not the factory: another module, a relative module outside
    // packages/utils, and a local function.
    "import { createQueryKey } from 'somewhere-else'\nexport const recordsKey = createQueryKey<'records', string>('records')",
    "import { createQueryKey } from './queryKey'\nexport const recordsKey = createQueryKey<'records', string>('records')",
    "const createQueryKey = <TKey extends string, TVariables>(key: TKey) => [key] as const\nexport const recordsKey = createQueryKey<'records', string>('records')",
  ],
  invalid: [
    reported(keyWith("'records', string")),
    reported(keyWith("'records', number")),
    reported(keyWith("'records', bigint")),
    reported(keyWith("'records', boolean")),
    reported(keyWith("'records', symbol")),
    reported(keyWith("'records', null")),
    reported(keyWith("'records', 'alice'")),
    reported(keyWith("'records', 5")),
    // A template literal type such as viem's Address.
    reported(
      keyWith(
        "'records', Address",
        `type Address = ${templateLiteralType('0x')}\n`,
      ),
    ),
    reported(keyWith("'records', string[]")),
    reported(keyWith("'records', ReadonlyArray<string>")),
    reported(keyWith("'records', [string, number]")),
    reported(keyWith("'records', readonly [name: string]")),
    reported(keyWith("'records', { readonly name: string } | string")),
    reported(keyWith("'records', { readonly name: string } | null")),
    reported(
      keyWith(
        "'records', Pair",
        'type Pair = readonly [name: string, coin: number]\n',
      ),
    ),
    // Renamed on import, still the factory.
    reported(
      "import { createQueryKey as makeKey } from '@ens-apps/utils/tanstack-query/queryKey'\nexport const recordsKey = makeKey<'records', string>('records')",
    ),
  ],
})
