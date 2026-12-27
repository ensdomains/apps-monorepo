import { match } from 'ts-pattern'
import { isContractRevert } from '@/utils/errors/isContractRevert'

export const resolverKeyFallback = (input: {
  readonly isAborted: boolean
  readonly isPublicResolver: boolean
}) =>
  match(input)
    .with({ isAborted: true }, () => 'stop' as const)
    .with({ isPublicResolver: true }, () => 'legacy' as const)
    .otherwise(() => 'direct' as const)

export const shouldRetryLegacy = (error: unknown, isAborted: boolean) =>
  isAborted === false && isContractRevert(error)
