import type { NameSummary, ReadNamesForAddress } from '@ens-apps/indexer/reads'
import { QueryClient } from '@tanstack/react-query'
import { ok, okAsync } from 'neverthrow'
import type { Address } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import {
  getDashboardRoles,
  getDashboardRolesQueryOptions,
} from './getDashboardRoles'

const readConfiguredNames = vi.hoisted(() => vi.fn<ReadNamesForAddress>())
vi.mock('@/lib/indexer', () => ({
  indexer: { getNamesForAddress: readConfiguredNames },
}))

const WALLET: Address = '0x1111111111111111111111111111111111111111'
const ACCOUNT: Address = '0x2222222222222222222222222222222222222222'

const summary = (heldPowers: readonly string[]): NameSummary => ({
  name: 'a.eth',
  displayName: 'a.eth',
  namehash: '0x01',
  protocol: 'v2',
  relations: ['role_holder'],
  isPrimary: false,
  isMigrated: false,
  isWrapped: false,
  registrationStatus: 'active',
  expiresAt: null,
  servedExpiry: null,
  graceEndsAt: null,
  registeredAt: null,
  createdAt: null,
  heldPowers,
})

describe('getDashboardRoles', () => {
  it('uses the configured indexer for the role counts alongside the names list', async () => {
    readConfiguredNames.mockReturnValue(
      okAsync({
        items: [summary(['set_resolver'])],
        nextCursor: null,
        totalCount: 1,
      }),
    )
    const roles = await new QueryClient().fetchQuery(
      getDashboardRolesQueryOptions([WALLET]),
    )
    expect(roles.get('a.eth')?.count).toBe(1)
  })

  it("reads each address's ENSv2 roles and merges them by name", async () => {
    const readNames = vi.fn<ReadNamesForAddress>((query) =>
      okAsync({
        items: [
          summary(query.address === WALLET ? ['set_resolver'] : ['renew']),
        ],
        nextCursor: null,
        totalCount: 1,
      }),
    )

    const result = await getDashboardRoles(readNames, [WALLET, ACCOUNT])

    expect(readNames).toHaveBeenCalledWith(
      expect.objectContaining({
        address: WALLET,
        protocol: 'v2',
        includeRoles: true,
      }),
      expect.anything(),
    )
    expect(result.map((roles) => roles.get('a.eth')?.count)).toEqual(ok(2))
  })
})
