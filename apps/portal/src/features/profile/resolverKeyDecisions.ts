import type { BignameError } from '@ens-apps/indexer/bigname'
import { match } from 'ts-pattern'
import { isContractRevert } from '@/utils/errors/isContractRevert'

export const resolverKeyFallback = (input: {
  readonly isAborted: boolean
  readonly isInventoryUnavailable: boolean
  readonly code: BignameError['code']
  readonly isPublicResolver: boolean
}) =>
  match(input)
    .with({ isAborted: true }, () => 'stop' as const)
    .with({ isPublicResolver: true }, () => 'legacy' as const)
    .with(
      { isInventoryUnavailable: false, code: 'not_found' },
      () => 'direct' as const,
    )
    .otherwise(() => 'windowed' as const)

export const shouldRetryLegacy = (error: unknown, isAborted: boolean) =>
  isAborted === false && isContractRevert(error)
