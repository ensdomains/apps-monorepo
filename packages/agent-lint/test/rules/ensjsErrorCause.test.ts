import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { ESLint } from 'eslint'
import { afterAll, describe, expect, it } from 'vitest'
import { ensjsErrorCause } from '../../rules/ensjsErrorCause.ts'
import { eslintConfig } from '../../src/eslintConfig.ts'
import { packageDir } from '../../src/paths.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      projectService: true,
      tsconfigRootDir: join(
        import.meta.dirname,
        '..',
        'rule-fixtures',
        'ensjs-error-cause',
      ),
    },
  },
})

const imports = `
import { TaggedError } from '@ens-apps/utils/neverthrow'
import {
  getName,
  getOwner,
  getPrice,
  getResolver,
  type GetNameErrorType,
  type GetOwnerErrorType,
  type GetResolverErrorType,
} from '@ensdomains/ensjs/public'
import { getSubnames } from '@ensdomains/ensjs/subgraph'
import { fromPromise, ResultAsync } from 'neverthrow'
import { readContract } from 'viem/actions'
declare const client: unknown
`

const untyped = (
  errorType: string,
  entryPoint: string,
  found: string,
  caught = 'error',
) => ({
  messageId: 'untyped' as const,
  data: { errorType, entryPoint, found, caught },
})

ruleTester.run('ensjs-error-cause', ensjsErrorCause, {
  valid: [
    // The ENSjs error type itself, under an alias.
    `${imports}
type NameFailure = GetNameErrorType
class LoadError extends TaggedError('LoadError')<{ cause: NameFailure }> {}
export const load = fromPromise(getName(client, { address: '0x1' }), (error) => new LoadError({ cause: error as NameFailure }))`,
    // A union of two ENSjs error types, for a class two calls share.
    `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: GetNameErrorType | GetOwnerErrorType }> {}
export const name = fromPromise(getName(client, { address: '0x1' }), (error) => new LoadError({ cause: error as GetNameErrorType }))
export const owner = fromPromise(getOwner(client, { name: 'a.eth' }), (error) => new LoadError({ cause: error as GetOwnerErrorType }))`,
    // An error type that is one intersection, read back through the class.
    `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: GetResolverErrorType }> {}
export const load = fromPromise(getResolver(client, { name: 'a.eth' }), (error) => new LoadError({ cause: error as GetResolverErrorType }))`,
    // A mapper that builds no cause.
    `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: unknown }> {}
export const load = fromPromise(getName(client, { address: '0x1' }), () => new LoadError({ message: 'Could not read the name.' }))`,
    // A mapper that returns something other than new X(…).
    `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: unknown }> {}
const toLoadError = (error: unknown) => new LoadError({ cause: error })
export const load = fromPromise(getName(client, { address: '0x1' }), toLoadError)
export const again = fromPromise(getName(client, { address: '0x1' }), (error) => toLoadError(error))`,
    // A cause built from the rejection, not the rejection itself.
    `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: string }> {}
export const load = fromPromise(getName(client, { address: '0x1' }), (error) => new LoadError({ cause: String(error) }))`,
    // An ENSjs function with no …ErrorType export.
    `${imports}
class PriceError extends TaggedError('PriceError')<{ cause: unknown }> {}
export const price = fromPromise(getPrice(client, { name: 'a.eth' }), (error) => new PriceError({ cause: error }))`,
    // A first argument that is not a direct ENSjs call.
    `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: unknown }> {}
export const both = fromPromise(Promise.all([getName(client, { address: '0x1' }), getOwner(client, { name: 'a.eth' })]), (error) => new LoadError({ cause: error }))`,
    `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: unknown }> {}
const readName = (address: string) => getName(client, { address })
export const load = fromPromise(readName('0x1'), (error) => new LoadError({ cause: error }))`,
    // A viem call.
    `${imports}
class ReadError extends TaggedError('ReadError')<{ cause: unknown }> {}
export const read = fromPromise(readContract(client, { functionName: 'owner' }), (error) => new ReadError({ cause: error }))`,
    // A class that also wraps a failure the rule cannot type may keep a wider cause.
    `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: unknown }> {}
const readFallback = async (name: string): Promise<string | null> => name
export const name = fromPromise(getName(client, { address: '0x1' }), (error) => new LoadError({ cause: error }))
export const fallback = fromPromise(readFallback('a.eth'), (error) => new LoadError({ cause: error }))`,
    // A cause other than unknown, in a class that also holds a typed value of its own.
    `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: Error }> {}
declare const parseFailure: Error
export const name = fromPromise(getName(client, { address: '0x1' }), (error) => new LoadError({ cause: error as Error }))
export const parsed = new LoadError({ cause: parseFailure })`,
    // A second instance inside the mapper holds the rejection outside the returned one.
    `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: unknown }> {}
declare const log: (value: unknown) => void
export const load = fromPromise(getName(client, { address: '0x1' }), (error) => {
  log(new LoadError({ cause: error }))
  return new LoadError({ cause: error })
})`,
    // An exported class may be built elsewhere with a failure of another kind.
    `${imports}
export class LoadError extends TaggedError('LoadError')<{ cause: unknown }> {}
export const load = fromPromise(getName(client, { address: '0x1' }), (error) => new LoadError({ cause: error }))`,
    // A class used other than in new X(…).
    `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: unknown }> {}
export const errorClass = LoadError
export const load = fromPromise(getName(client, { address: '0x1' }), (error) => new LoadError({ cause: error }))`,
    // A class not built from TaggedError.
    `${imports}
class LoadError extends Error { readonly _tag = 'LoadError' as const; constructor(readonly options: { cause: unknown }) { super() } }
export const load = fromPromise(getName(client, { address: '0x1' }), (error) => new LoadError({ cause: error }))`,
    // A fromPromise that is not neverthrow's.
    `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: unknown }> {}
const lift = { fromPromise: <T,>(promise: Promise<T>, mapper: (error: unknown) => LoadError) => [promise, mapper] as const }
export const load = lift.fromPromise(getName(client, { address: '0x1' }), (error) => new LoadError({ cause: error }))`,
  ],
  invalid: [
    {
      code: `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: unknown }> {}
export const load = fromPromise(getName(client, { address: '0x1' }), (error) => new LoadError({ cause: error }))`,
      errors: [
        untyped('GetNameErrorType', '@ensdomains/ensjs/public', 'unknown'),
      ],
    },
    {
      // Shorthand, and a cast in the mapper that the class's field undoes.
      code: `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: unknown }> {}
export const load = fromPromise(getName(client, { address: '0x1' }), (cause) => new LoadError({ cause }))
export const cast = fromPromise(getName(client, { address: '0x1' }), (error) => new LoadError({ cause: error as GetNameErrorType }))`,
      errors: [
        untyped(
          'GetNameErrorType',
          '@ensdomains/ensjs/public',
          'unknown',
          'cause',
        ),
        untyped('GetNameErrorType', '@ensdomains/ensjs/public', 'unknown'),
      ],
    },
    {
      // A class with no cause field of its own keeps Error's unknown.
      code: `${imports}
class LoadError extends TaggedError('LoadError') {}
export const load = fromPromise(getName(client, { address: '0x1' }), (error) => new LoadError({ cause: error }))`,
      errors: [
        untyped('GetNameErrorType', '@ensdomains/ensjs/public', 'unknown'),
      ],
    },
    {
      code: `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: Error }> {}
export const load = fromPromise(getName(client, { address: '0x1' }), (error) => new LoadError({ cause: error as Error }))`,
      errors: [
        untyped('GetNameErrorType', '@ensdomains/ensjs/public', 'Error'),
      ],
    },
    {
      // A narrower type: another function's error type.
      code: `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: GetOwnerErrorType }> {}
export const load = fromPromise(getName(client, { address: '0x1' }), (error) => new LoadError({ cause: error as GetOwnerErrorType }))`,
      errors: [
        untyped(
          'GetNameErrorType',
          '@ensdomains/ensjs/public',
          'GetOwnerErrorType',
        ),
      ],
    },
    {
      // ResultAsync.fromPromise, an aliased import, a block-bodied mapper.
      code: `${imports}
import { getName as ensjsGetName } from '@ensdomains/ensjs/public'
class LoadError extends TaggedError('LoadError')<{ cause: unknown }> {}
export const load = ResultAsync.fromPromise(ensjsGetName(client, { address: '0x1' }), function (error) {
  return new LoadError({ cause: error })
})`,
      errors: [
        untyped('GetNameErrorType', '@ensdomains/ensjs/public', 'unknown'),
      ],
    },
    {
      // A namespace import and another entry point.
      code: `${imports}
import * as subgraph from '@ensdomains/ensjs/subgraph'
class SubnamesError extends TaggedError('SubnamesError')<{ cause: unknown }> {}
export const load = fromPromise(subgraph.getSubnames(client, { name: 'a.eth' }), (error) => new SubnamesError({ cause: error }))
export const direct = fromPromise(getSubnames(client, { name: 'a.eth' }), (error) => new SubnamesError({ cause: error }))`,
      errors: [
        untyped(
          'GetSubnamesErrorType',
          '@ensdomains/ensjs/subgraph',
          'unknown',
        ),
        untyped(
          'GetSubnamesErrorType',
          '@ensdomains/ensjs/subgraph',
          'unknown',
        ),
      ],
    },
    {
      // An ENSjs function handed on by one of our modules is still ENSjs's.
      code: `${imports}
import { getName as readName } from 'name-reads'
class LoadError extends TaggedError('LoadError')<{ cause: unknown }> {}
export const load = fromPromise(readName(client, { address: '0x1' }), (error) => new LoadError({ cause: error }))`,
      errors: [
        untyped(
          'GetNameErrorType',
          'the ENSjs entry point that exports getName',
          'unknown',
        ),
      ],
    },
    {
      // A class shared with a viem call and a typed value: every failure has a type.
      code: `${imports}
class LoadError extends TaggedError('LoadError')<{ cause: unknown }> {}
declare const parseFailure: Error
export const name = fromPromise(getName(client, { address: '0x1' }), (error) => new LoadError({ cause: error }))
export const read = fromPromise(readContract(client, { functionName: 'owner' }), (error) => new LoadError({ cause: error }))
export const parsed = new LoadError({ cause: parseFailure })
export const plain = new LoadError({ message: 'No name.' })`,
      errors: [
        untyped('GetNameErrorType', '@ensdomains/ensjs/public', 'unknown'),
      ],
    },
  ],
})

const repoRoot = join(packageDir, '..', '..')
const RULE = 'agent/ensjs-error-cause'
const SIBLING = 'agent/tagged-error-channel'

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const eslint = new ESLint({
  cwd: repoRoot,
  overrideConfigFile: true,
  overrideConfig: [...eslintConfig(repoRoot)],
})

/** A rule's computed severity for a file at this path, as ESLint gives it. */
const severityFor = async (rule: string, path: string): Promise<unknown> => {
  const config: unknown = await eslint.calculateConfigForFile(
    join(repoRoot, path),
  )
  const setting =
    isRecord(config) && isRecord(config.rules) ? config.rules[rule] : undefined
  return Array.isArray(setting) ? setting[0] : setting
}

describe(`${RULE} runs where the other typed source rules run`, () => {
  it.each([
    'apps/portal/src/features/names/loadName.ts',
    'apps/manager/src/features/names/NameCard.tsx',
    'workers/api-worker/src/app/routes/names.ts',
    'apps/portal/src/features/names/loadName.test.ts',
    'apps/portal/src/features/names/NameCard.stories.tsx',
    'apps/portal/src/features/names/loadName.mock.ts',
    'apps/portal/src/__mocks__/loadName.ts',
    'e2e/tests/names.ts',
  ])('%s', async (path) => {
    expect(await severityFor(RULE, path)).toEqual(
      await severityFor(SIBLING, path),
    )
  })

  it('is on in source code and off in tests, stories and mocks', async () => {
    expect(
      await Promise.all(
        [
          'apps/portal/src/features/names/loadName.ts',
          'apps/portal/src/features/names/loadName.test.ts',
          'apps/portal/src/features/names/NameCard.stories.tsx',
          'apps/portal/src/features/names/loadName.mock.ts',
        ].map((path) => severityFor(RULE, path)),
      ),
    ).toEqual([2, undefined, undefined, undefined])
  })
})
