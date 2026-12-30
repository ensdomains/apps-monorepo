import { expect, it } from 'vitest'
import { resolverKeyFallback, shouldRetryLegacy } from './resolverKeyDecisions'

it.each([
  [true, true, 'stop'],
  [true, false, 'stop'],
  [false, true, 'legacy'],
  [false, false, 'direct'],
] as const)(
  'chooses resolver discovery for cancelled=%s public=%s',
  (isAborted, isPublicResolver, expected) => {
    expect(
      resolverKeyFallback({
        isAborted,
        isPublicResolver,
      }),
    ).toBe(expected)
  },
)

it.each([
  ['ExecutionRevertedError', false, true],
  ['ExecutionRevertedError', true, false],
  ['TimeoutError', false, false],
] as const)(
  'checks a nested %s with cancellation=%s before switching event formats',
  (name, isAborted, expected) => {
    expect(shouldRetryLegacy({ cause: { name } }, isAborted)).toBe(expected)
  },
)
