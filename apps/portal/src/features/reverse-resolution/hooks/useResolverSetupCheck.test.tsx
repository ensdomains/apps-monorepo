import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { PropsWithChildren } from 'react'
import { expect, it, vi } from 'vitest'
import {
  getPrimaryNamePlan,
  type PrimaryNamePlanInput,
  shouldShowResolverSetup,
} from '../helpers/primaryNamePlan'
import { useResolverSetupCheck } from './useResolverSetupCheck'

it('keeps setup open on RPC failure and releases it after a successful retry', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const account = '0x1111111111111111111111111111111111111111'
  const read = vi
    .fn<() => Promise<typeof account>>()
    .mockRejectedValueOnce(new Error('RPC unavailable'))
    .mockResolvedValue(account)
  const refetchPermissions = vi.fn().mockResolvedValue(undefined)
  const refetchPermission = vi.fn().mockResolvedValue(undefined)
  const { result } = renderHook(
    () => {
      const address = useQuery({
        queryKey: ['address'],
        queryFn: read,
        enabled: false,
      })
      const check = useResolverSetupCheck({
        name: 'sub.alice.eth',
        account,
        refetchAddress: address.refetch,
        refetchPermissions,
      })
      const current: PrimaryNamePlanInput = {
        account,
        name: 'sub.alice.eth',
        isOwner: true,
        isExpired: false,
        primaryName: null,
        forwardAddress: address.data,
        reach: 'reachable',
        canSetAddress: false,
        hasAddrReverse: false,
      }
      return {
        check,
        visible: shouldShowResolverSetup(
          getPrimaryNamePlan(current),
          false,
          null,
          check.status,
          current,
        ),
      }
    },
    {
      wrapper: ({ children }: PropsWithChildren) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  )

  act(() => result.current.check.mutate(refetchPermission))
  await waitFor(() => expect(result.current.check.isError).toBe(true))
  expect(result.current.visible).toBe(true)
  refetchPermission.mockRejectedValueOnce(new Error('Registry unavailable'))
  act(() => result.current.check.mutate(refetchPermission))
  await waitFor(() => expect(result.current.check.isSuccess).toBe(true))
  expect(result.current.visible).toBe(false)
  expect(result.current.check.hasResolverPermissionError).toBe(true)
  expect(refetchPermission).toHaveBeenCalledTimes(2)
  expect(refetchPermissions).toHaveBeenCalledTimes(2)
})
