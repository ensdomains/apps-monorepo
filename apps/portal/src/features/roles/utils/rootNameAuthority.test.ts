import type { Role } from '@ensdomains/ensjs/utils/v2'
import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import { getRegistryWideRoles, rootNameAuthority } from './rootNameAuthority'

const ALICE: Address = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const BOB: Address = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

const holder = (account: Address, ...roles: Role[]) => ({ account, roles })

describe('rootNameAuthority', () => {
  it('reports nobody when there are no root holders', () => {
    expect(rootNameAuthority([])).toEqual([])
    expect(rootNameAuthority(undefined)).toEqual([])
  })

  it('lists the powers a root holder can exercise over the name', () => {
    // chakri.eth's subregistry root, as measured on Sepolia.
    expect(
      rootNameAuthority([
        holder(
          ALICE,
          'ROLE_UNREGISTER',
          'ROLE_SET_RESOLVER',
          'ROLE_SET_SUBREGISTRY',
          'ROLE_RENEW',
          'ROLE_REGISTRAR',
        ),
      ]),
    ).toEqual([
      {
        account: ALICE,
        powers: [
          'ROLE_UNREGISTER',
          'ROLE_SET_RESOLVER',
          'ROLE_SET_SUBREGISTRY',
        ],
        roles: ['ROLE_UNREGISTER', 'ROLE_SET_RESOLVER', 'ROLE_SET_SUBREGISTRY'],
      },
    ])
  })

  it('counts an _ADMIN variant as the power itself', () => {
    // A root admin can grant itself the regular role at will, so the authority
    // is the same. Root holders are exempt from the registered-name rule that
    // only regular roles may be granted.
    expect(
      rootNameAuthority([holder(ALICE, 'ROLE_SET_RESOLVER_ADMIN')]),
    ).toEqual([
      {
        account: ALICE,
        powers: ['ROLE_SET_RESOLVER'],
        roles: ['ROLE_SET_RESOLVER_ADMIN'],
      },
    ])
  })

  it('does not list the same power twice when both variants are held', () => {
    expect(
      rootNameAuthority([
        holder(ALICE, 'ROLE_UNREGISTER', 'ROLE_UNREGISTER_ADMIN'),
      ]),
    ).toEqual([
      {
        account: ALICE,
        powers: ['ROLE_UNREGISTER'],
        roles: ['ROLE_UNREGISTER', 'ROLE_UNREGISTER_ADMIN'],
      },
    ])
  })

  it('says nothing for the .eth registry root', () => {
    // As measured: registrar, register-reserved, set-parent and set-uri govern
    // the registry, and renew can only extend an expiry. None of it is
    // authority against a 2LD's owner, so nobody is listed there.
    expect(
      rootNameAuthority([
        holder(ALICE, 'ROLE_REGISTRAR', 'ROLE_REGISTRAR_ADMIN', 'ROLE_RENEW'),
        holder(
          BOB,
          'ROLE_REGISTER_RESERVED',
          'ROLE_SET_PARENT',
          'ROLE_SET_URI',
        ),
      ]),
    ).toEqual([])
  })

  it('never lists transfer, which a root grant cannot authorise', () => {
    // The transfer gate checks the role on the token's owner, and ERC-1155
    // still requires the caller to be that owner or approved, so a root holder
    // cannot move anyone else's name even though `hasRoles` answers true.
    expect(
      rootNameAuthority([holder(ALICE, 'ROLE_CAN_TRANSFER_ADMIN')]),
    ).toEqual([])
  })

  it.each<Role>(['ROLE_UPGRADE', 'ROLE_UPGRADE_ADMIN'])(
    'counts %s only where Upgrade can reach the name',
    (role) => {
      expect(rootNameAuthority([holder(ALICE, role)])).toEqual([])
      expect(
        rootNameAuthority([holder(ALICE, role)], { isUpgradeAuthority: true }),
      ).toEqual([{ account: ALICE, powers: ['ROLE_UPGRADE'], roles: [role] }])
    },
  )

  it('keeps only the holders with authority', () => {
    expect(
      rootNameAuthority([
        holder(ALICE, 'ROLE_RENEW'),
        holder(BOB, 'ROLE_UNREGISTER'),
      ]),
    ).toEqual([
      { account: BOB, powers: ['ROLE_UNREGISTER'], roles: ['ROLE_UNREGISTER'] },
    ])
  })
})

describe('getRegistryWideRoles', () => {
  const ROOT = [holder(ALICE, 'ROLE_UNREGISTER', 'ROLE_UPGRADE')]
  const run = (
    overrides: Partial<Parameters<typeof getRegistryWideRoles>[0]> = {},
  ) =>
    getRegistryWideRoles({
      holders: ROOT,
      isPendingUpgrade: false,
      isEmancipated: false,
      isVerifiedUserRegistry: true,
      ...overrides,
    })

  it('lists Upgrade on a current UserRegistry the chain says is not emancipated', () => {
    expect(run()).toEqual({
      isEmancipated: false,
      holders: [
        {
          account: ALICE,
          powers: ['ROLE_UNREGISTER', 'ROLE_UPGRADE'],
          roles: ['ROLE_UNREGISTER', 'ROLE_UPGRADE'],
        },
      ],
    })
  })

  it.each<[string, Partial<Parameters<typeof getRegistryWideRoles>[0]>]>([
    [
      'a registry that is not a current UserRegistry, like .eth',
      { isVerifiedUserRegistry: false },
    ],
    ['a registry not yet checked', { isVerifiedUserRegistry: undefined }],
    ['an emancipation not yet read', { isEmancipated: undefined }],
    ['a registry that needs an upgrade', { isPendingUpgrade: true }],
  ])('leaves Upgrade out on %s', (_, overrides) => {
    expect(run(overrides)).toEqual({
      isEmancipated: false,
      holders: [
        {
          account: ALICE,
          powers: ['ROLE_UNREGISTER'],
          roles: ['ROLE_UNREGISTER'],
        },
      ],
    })
  })

  it('lists nobody once the chain says emancipated, over an indexer still listing removed roles', () => {
    expect(run({ isEmancipated: true })).toEqual({
      isEmancipated: true,
      holders: [],
    })
  })

  it('never calls a registry that needs an upgrade emancipated', () => {
    expect(
      run({ isPendingUpgrade: true, isEmancipated: true }).isEmancipated,
    ).toBe(false)
  })
})
