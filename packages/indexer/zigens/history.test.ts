import { describe, expect, it } from 'vitest'
import { parseEventData, toHistoryEvent } from './history'
import type { ZigensEvent } from './zigens.types'

const TX = '0xa4435ccd6a6f28124906fb1022f6fc9f154e10b7a90790a41a56acde019a0785'
const NODE =
  '0xccf9e52d2de9c7f2c2792c4767522318d95cf7b7e79a3dea4db175b8545c8e1f'
const TOKEN_ID =
  '105286035894157384190491929522901316734601555943154660220749822853699736698880'
const CONTEXT = { chainId: 11155111, roleContract: 'registry' } as const

// Rows recorded from Sepolia zigens for the registration of afasf.eth.
const event = (type: string, data: string): ZigensEvent => ({
  id: `${TX}-117`,
  type,
  blockNumber: 12153842,
  transactionHash: TX,
  timestamp: 1794911784,
  contractAddress: '0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4',
  name: 'afasf.eth',
  namehash: NODE,
  data,
})

describe('parseEventData', () => {
  it('keeps a uint256 exact instead of rounding it to a double', () => {
    expect(parseEventData(`{"tokenId":${TOKEN_ID},"value":1}`)).toEqual({
      tokenId: TOKEN_ID,
      value: 1,
    })
  })

  it('leaves long digit runs inside a string alone', () => {
    expect(
      parseEventData(
        '{"key":"invoice","value":"invoice:1234567890123456,paid \\"9999999999999999\\""}',
      ),
    ).toEqual({
      key: 'invoice',
      value: 'invoice:1234567890123456,paid "9999999999999999"',
    })
  })
})

describe('toHistoryEvent', () => {
  it.each([
    [12287092, '0x1', ['renew']],
    [12287093, '0x1', ['can_transfer']],
    [12287093, '0x0', ['renew', 'can_transfer']],
  ] as const)(
    'decodes Sepolia registry permissions at block %s on resource %s',
    (blockNumber, resource, powers) => {
      const row = event(
        'EACRolesChanged',
        JSON.stringify({
          resource,
          oldRoleBitmap: '0x0',
          newRoleBitmap: '0x10010000',
        }),
      )
      expect(toHistoryEvent({ ...row, blockNumber }, CONTEXT)).toMatchObject({
        data: { powers, added_powers: powers },
      })
    },
  )

  it('pairs each registration only with its own payment in a batch', () => {
    const actionId = (
      type: string,
      token: string,
      namehash: string | null = '0x01',
    ) => {
      const row = toHistoryEvent(
        { ...event(type, `{"tokenId":${token}}`), namehash },
        CONTEXT,
      )
      return row?.type === 'registration' ? row.data?.action_id : undefined
    }
    const registered = actionId('LabelRegistered', TOKEN_ID)
    expect(registered).toBe(actionId('NameRegistered', TOKEN_ID))
    expect(registered).not.toBe(actionId('NameRegistered', '42', '0x02'))
    expect(registered).not.toBe(actionId('NameRegistered', TOKEN_ID, '0x03'))
    expect(actionId('LabelRegistered', TOKEN_ID, null)).toBeUndefined()
    expect(registered).toBe(
      actionId('NameRegistered', String(BigInt(TOKEN_ID) + 1n)),
    )
  })

  it('matches a twin whose namehash is only available on the linked domain', () => {
    const row = {
      ...event('NameRegistered', '{"tokenId":1}'),
      namehash: null,
      domain: {
        id: NODE,
        name: 'afasf.eth',
        tokenId: '0x02',
        registrationDate: 1794911784,
      },
    }
    expect(toHistoryEvent(row, CONTEXT)).toMatchObject({
      data: { action_id: `${TX}:${NODE}` },
    })
  })

  it('keeps a registration-block link and its later clear in the same registration', () => {
    const domain = {
      id: NODE,
      name: 'afasf.eth',
      tokenId: '0x02',
      registrationDate: 1794911784,
    }
    const link = event(
      'SubregistryUpdated',
      '{"subregistry":"0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4"}',
    )
    const clear = event(
      'SubregistryUpdated',
      '{"subregistry":"0x0000000000000000000000000000000000000000"}',
    )
    expect(
      [link, { ...clear, timestamp: link.timestamp + 12 }].map(
        (write) =>
          toHistoryEvent({ ...write, domain }, { ...CONTEXT, protocol: 'v2' })
            ?.registrationId,
      ),
    ).toEqual(['0x02', '0x02'])
  })

  it.each([
    ['v2', 1794911783, '0x02'],
    ['v2', 1794911784, null],
    ['v2', 1794911785, null],
    ['v2', null, null],
    ['v1', 1794911783, null],
  ] as const)(
    'scopes %s subregistry writes to registration starting at %s',
    (protocol, registrationDate, expected) => {
      const row = {
        ...event('SubregistryUpdated', '{"canonicalId":1}'),
        domain: {
          id: NODE,
          name: 'afasf.eth',
          tokenId: '0x02',
          registrationDate,
        },
      }
      expect(
        toHistoryEvent(row, { ...CONTEXT, protocol })?.registrationId,
      ).toBe(expected)
    },
  )

  it.each([
    ['ABIUpdated', { contentType: 1 }, { key: 'abi:1' }],
    [
      'InterfaceUpdated',
      { interfaceID: '0x01ffc9a7' },
      { key: 'interface:0x01ffc9a7' },
    ],
    ['NameUpdated', { name: 'test.eth' }, { key: 'name', value: 'test.eth' }],
    ['AddressUpdated', { coinType: 60 }, { key: 'addr:60' }],
    ['Cleared', {}, { action: 'record_version_changed' }],
  ] as const)('maps %s on a shared record', (type, fields, data) => {
    const row = event(type, JSON.stringify({ ...fields, recordId: '4' }))
    expect(toHistoryEvent(row, CONTEXT)).toMatchObject({
      kind: type === 'Cleared' ? 'RecordVersionChanged' : 'RecordChanged',
      data: { ...data, record_id: '4' },
    })
  })

  it.each([
    ['NameUnwrapped', 'AuthorityTransferred', { action: 'name_unwrapped' }],
    ['FusesSet', 'PermissionChanged', { fuses: 65536 }],
    ['NameMigrated', 'MigrationApplied', { action: 'migration_applied' }],
    ['AddressChanged', 'RecordChanged', { key: 'addr:60' }],
    ['ABIChanged', 'RecordChanged', { key: 'abi:1' }],
    ['InterfaceChanged', 'RecordChanged', { key: 'interface:0xe4f37f79' }],
  ] as const)('maps the ENSv1 %s payload', (type, kind, data) => {
    const row = event(
      type,
      '{"fuses":65536,"contentType":1,"interfaceID":"0xe4f37f79","address":"0xd8da6bf26964af9d7eed9e03e53415d37aa96045"}',
    )
    expect(toHistoryEvent(row, { ...CONTEXT, protocol: 'v1' })).toMatchObject({
      kind,
      data,
    })
  })

  it.each([
    {
      case: 'a registry registration, as the registered twin',
      event: event(
        'LabelRegistered',
        `{"name":"afasf.eth","tokenId":${TOKEN_ID},"owner":"0xda53c38ffacb571f904587e46a8ebf3f5f45e945","expiry":1826469384}`,
      ),
      type: 'registration',
      kind: 'LabelRegistered',
      data: {
        action: 'registration_granted',
        owner: '0xda53c38ffacb571f904587e46a8ebf3f5f45e945',
        token_id: TOKEN_ID,
        expires_at: '1826469384',
        action_id: `${TX}:${NODE}`,
        action_role: 'registered',
      },
    },
    {
      case: 'the controller registration, as the linked twin with its payment',
      event: event(
        'NameRegistered',
        `{"label":"afasf","tokenId":${TOKEN_ID},"owner":"0xda53c38ffacb571f904587e46a8ebf3f5f45e945","paymentToken":"0x1c7d4b196cb0c7b01d743fbc6116a902379c7238","basePrice":0,"premium":5}`,
      ),
      type: 'registration',
      kind: 'RegistrationGranted',
      data: {
        action: 'registration_granted',
        owner: '0xda53c38ffacb571f904587e46a8ebf3f5f45e945',
        token_id: TOKEN_ID,
        payment_token: {
          chain_id: 11155111,
          address: '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238',
        },
        base_cost: '0',
        premium: '5',
        cost: '5',
        action_id: `${TX}:${NODE}`,
        action_role: 'linked',
      },
    },
    {
      case: 'a mint, keeping the zero sender',
      event: event(
        'Transfer',
        `{"operator":"0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3","from":"0x0000000000000000000000000000000000000000","to":"0xda53c38ffacb571f904587e46a8ebf3f5f45e945","id":${TOKEN_ID},"value":1}`,
      ),
      type: 'transfer',
      kind: 'TokenControlTransferred',
      data: {
        action: 'token_transferred',
        from: '0x0000000000000000000000000000000000000000',
        to: '0xda53c38ffacb571f904587e46a8ebf3f5f45e945',
        operator: '0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3',
        token_id: TOKEN_ID,
      },
    },
    {
      case: 'a role grant, decoded to powers',
      event: event(
        'EACRolesChanged',
        '{"resource":"0xe8c5c8d73378235ad4ededf465ddcc76c2789d9760ed41a210cc782700000000","account":"0xda53c38ffacb571f904587e46a8ebf3f5f45e945","oldRoleBitmap":"0x00","newRoleBitmap":"0x0000000000000000000000001110000000000000000000000000000001100000"}',
      ),
      type: 'permission',
      kind: 'EACRolesChanged',
      data: {
        action: 'permission_changed',
        address: '0xda53c38ffacb571f904587e46a8ebf3f5f45e945',
        grant_scope: { kind: 'registry', detail: {} },
        powers: [
          'set_subregistry',
          'set_resolver',
          'admin_set_subregistry',
          'admin_set_resolver',
          'can_transfer_admin',
        ],
        added_powers: [
          'set_subregistry',
          'set_resolver',
          'admin_set_subregistry',
          'admin_set_resolver',
          'can_transfer_admin',
        ],
        removed_powers: [],
      },
    },
    {
      case: 'a text record, in the record-key grammar',
      event: event(
        'TextUpdated',
        '{"namehash":"0xccf9e52d2de9c7f2c2792c4767522318d95cf7b7e79a3dea4db175b8545c8e1f","resolver":"0x5fea82d96b8dd71e33138c6cba615f8bcf088d3a","key":"avatar","value":"ipfs://x"}',
      ),
      type: 'record',
      kind: 'RecordChanged',
      data: {
        action: 'record_changed',
        key: 'text:avatar',
        value: 'ipfs://x',
        resolver: {
          chain_id: 11155111,
          address: '0x5fea82d96b8dd71e33138c6cba615f8bcf088d3a',
        },
        node: '0xccf9e52d2de9c7f2c2792c4767522318d95cf7b7e79a3dea4db175b8545c8e1f',
      },
    },
    // Payloads below recorded from mainnet zigens.
    {
      case: 'a contenthash write, keyed as bigname keys it',
      event: event(
        'ContenthashUpdated',
        '{"resolver":"0xcda5aeeec47fa51c0cba8932519f39a949d82f64","recordId":"1","contentHash":"0xe3010170"}',
      ),
      type: 'record',
      kind: 'RecordChanged',
      data: {
        action: 'record_changed',
        key: 'contenthash',
        value: '0xe3010170',
        record_id: '1',
        resolver: {
          chain_id: 11155111,
          address: '0xcda5aeeec47fa51c0cba8932519f39a949d82f64',
        },
      },
    },
    {
      case: 'a reverse name write as the `name` record',
      event: event(
        'NameChanged',
        '{"namehash":"0x1b5424f0ba4a844a82d5792abf40f1a7c381d0434f5e5fe9dad93e0dfca14f68","resolver":"0xf29100983e058b709f3d539b0c765937b804ac15","name":"kronikcruz.hoodfi.eth"}',
      ),
      type: 'record',
      kind: 'RecordChanged',
      data: {
        action: 'record_changed',
        key: 'name',
        value: 'kronikcruz.hoodfi.eth',
        resolver: {
          chain_id: 11155111,
          address: '0xf29100983e058b709f3d539b0c765937b804ac15',
        },
        node: '0x1b5424f0ba4a844a82d5792abf40f1a7c381d0434f5e5fe9dad93e0dfca14f68',
      },
    },
    {
      case: 'a record version reset',
      event: event(
        'VersionChanged',
        '{"namehash":"0xb1073b9160ef896b19338963aa5498d8018afd2cd547e8a997d17da2329fc994","resolver":"0x231b0ee14048e9dccd1d247744d114a4eb5e8e63","newVersion":2}',
      ),
      type: 'record',
      kind: 'RecordVersionChanged',
      data: {
        action: 'record_version_changed',
        record_version: '2',
        resolver: {
          chain_id: 11155111,
          address: '0x231b0ee14048e9dccd1d247744d114a4eb5e8e63',
        },
        node: '0xb1073b9160ef896b19338963aa5498d8018afd2cd547e8a997d17da2329fc994',
      },
    },
  ])('maps $case', ({ event: row, type, kind, data }) => {
    const mapped = toHistoryEvent(row, CONTEXT)

    expect(mapped).toMatchObject({
      name: 'afasf.eth',
      blockNumber: 12153842,
      timestamp: new Date(1794911784 * 1000),
      transactionHash: TX,
      logIndex: 117,
      type,
      kind,
    })
    expect(mapped?.data).toEqual(data)
  })

  it('marks a role change on the root resource as a root change', () => {
    const root = event(
      'EACRolesChanged',
      '{"resource":"0x0000000000000000000000000000000000000000000000000000000000000000","account":"0xda53c38ffacb571f904587e46a8ebf3f5f45e945","oldRoleBitmap":"0x01","newRoleBitmap":"0x00"}',
    )

    expect(toHistoryEvent(root, CONTEXT)).toMatchObject({
      kind: 'RootPermissionChanged',
      data: { grant_scope: { kind: 'root' }, removed_powers: ['registrar'] },
    })
  })

  it('drops an event type the screens never show', () => {
    expect(toHistoryEvent(event('CommitmentMade', '{}'), CONTEXT)).toBeNull()
  })
})
