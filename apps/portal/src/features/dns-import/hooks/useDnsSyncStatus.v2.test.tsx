import { renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { createTestQueryClient, createTestWrapper } from '@/test-utils'

const MANAGER = '0x0b08dA7068b73A579Bd5E8a8290ff8afd37bc32A' as const
const DNS_OWNER = '0x5eb3Bc0a489C5A8288765d2336659EbCA68FCd00' as const

vi.mock('@/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config')>()),
  dnsRegistrarV2: '0x1111111111111111111111111111111111111111',
}))
vi.mock('@ensdomains/ensjs/dns', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@ensdomains/ensjs/dns')>()),
  getDnsOwner: () => Promise.resolve(DNS_OWNER),
}))

const { useDnsSyncStatus } = await import('./useDnsSyncStatus')

it('lets the DNS owner sync a v2 name, without the v1 manager role', async () => {
  const { result } = renderHook(
    () =>
      useDnsSyncStatus({
        name: 'example.xyz',
        manager: MANAGER,
        protocolVersion: 'ENSv2',
        connectedAddress: DNS_OWNER,
      }),
    { wrapper: createTestWrapper(createTestQueryClient()) },
  )

  await waitFor(() => expect(result.current.status).toBe('syncable'))
  expect(result.current.isDnsManaged).toBe(false)
})
