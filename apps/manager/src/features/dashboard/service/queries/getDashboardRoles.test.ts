import type { NameSummary, ReadNamesForAddress } from '@ens-apps/indexer/reads'
import { ok, okAsync } from 'neverthrow'
import type { Address } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { getDashboardRoles } from './getDashboardRoles'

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
