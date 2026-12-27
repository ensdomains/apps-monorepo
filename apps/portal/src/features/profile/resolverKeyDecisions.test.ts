import { expect, it } from 'vitest'
import { resolverKeyFallback, shouldRetryLegacy } from './resolverKeyDecisions'

it.each([
  [true, true, 'network', true, 'stop'],
  [false, false, 'not_found', true, 'legacy'],
  [false, true, 'not_found', false, 'windowed'],
  [false, false, 'network', false, 'windowed'],
  [false, false, 'not_found', false, 'direct'],
] as const)(
  'chooses resolver discovery for cancelled=%s missing=%s error=%s public=%s',
  (isAborted, isInventoryUnavailable, code, isPublicResolver, expected) => {
    expect(
      resolverKeyFallback({
        isAborted,
        isInventoryUnavailable,
        code,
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
