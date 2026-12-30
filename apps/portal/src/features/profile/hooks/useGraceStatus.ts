import { useQuery } from '@tanstack/react-query'
import type { ProtocolVersion } from '@/utils/types'
import { getRegistrationDataQueryOptions } from './useRegistrationData'
import { getV1ExpiryQueryOptions } from './useV1Expiry'

export type UseGraceStatusParameters = {
  name: string
  protocolVersion: ProtocolVersion | undefined
}

export type UseGraceStatusReturnType = {
  isInGrace: boolean
  isExpired: boolean
  graceEndDate: Date | null
  cachedGraceEndDate?: Date | null
  isLoading: boolean
  error: Error | null
}

/** Grace from bigname's `grace_ends_at`: 28 days for a `.eth` name, none for a subname. */
export const v2GraceStatus = (
  {
    expiry,
    graceEnd,
  }: { readonly expiry: number; readonly graceEnd: number | null },
  nowSeconds: number,
) => {
  const graceEndSeconds = graceEnd ?? expiry
  return {
    isInGrace: nowSeconds > expiry && nowSeconds < graceEndSeconds,
    isExpired: nowSeconds > expiry,
    graceEndDate: new Date(graceEndSeconds * 1000),
  }
}

const cachedV1GraceEnd = (
  data:
    | {
        readonly expiry: bigint
        readonly gracePeriod: number
        readonly status: string
      }
    | null
    | undefined,
  nowSeconds: number,
) => {
  if (data?.status !== 'gracePeriod') return null
  const end = Number(data.expiry + BigInt(data.gracePeriod))
  return nowSeconds < end ? new Date(end * 1000) : null
}

export const getV2GraceState = (
  {
    data,
    error,
    isLoading,
  }: {
    readonly data?: {
      readonly expiry: number | null
      readonly graceEnd: number | null
    }
    readonly error: Error | null
    readonly isLoading: boolean
  },
  nowSeconds: number,
): UseGraceStatusReturnType => {
  const status =
    data && data.expiry !== null
      ? v2GraceStatus(
          { expiry: data.expiry, graceEnd: data.graceEnd },
          nowSeconds,
        )
      : null
  if (status && error === null && isLoading === false)
    return { ...status, isLoading, error }
  return {
    isInGrace: false,
    isExpired: false,
    graceEndDate: null,
    cachedGraceEndDate: error && status?.isInGrace ? status.graceEndDate : null,
    isLoading,
    error,
  }
}

export function useGraceStatus({
  name,
  protocolVersion,
}: UseGraceStatusParameters): UseGraceStatusReturnType {
  const v1Query = useQuery({
    ...getV1ExpiryQueryOptions({ name }),
    enabled: protocolVersion === 'ENSv1',
  })

  const v2Query = useQuery({
    ...getRegistrationDataQueryOptions({ name }),
    enabled: protocolVersion === 'ENSv2',
  })

  if (protocolVersion === 'ENSv1') {
    if (v1Query.isLoading) {
      return {
        isInGrace: false,
        isExpired: false,
        graceEndDate: null,
        isLoading: true,
        error: null,
      }
    }
    if (v1Query.error) {
      return {
        isInGrace: false,
        isExpired: false,
        graceEndDate: null,
        isLoading: false,
        error: v1Query.error,
        cachedGraceEndDate: cachedV1GraceEnd(
          v1Query.data,
          Math.floor(Date.now() / 1000),
        ),
      }
    }
    const data = v1Query.data
    if (!data) {
      return {
        isInGrace: false,
        isExpired: false,
        graceEndDate: null,
        isLoading: false,
        error: null,
      }
    }
    const graceEndSeconds = data.expiry + BigInt(data.gracePeriod)
    return {
      isInGrace: data.status === 'gracePeriod',
      isExpired: data.status !== 'active',
      graceEndDate: new Date(Number(graceEndSeconds) * 1000),
      isLoading: false,
      error: null,
    }
  }

  if (protocolVersion === 'ENSv2')
    return getV2GraceState(v2Query, Math.floor(Date.now() / 1000))

  return {
    isInGrace: false,
    isExpired: false,
    graceEndDate: null,
    isLoading: false,
    error: null,
  }
}
