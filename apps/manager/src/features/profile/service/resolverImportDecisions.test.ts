import type { RecordInventory } from '@ens-apps/indexer/reads'
import { describe, expect, it } from 'vitest'
import {
  getUneditableRecordWarnings,
  selectResolverInventory,
} from './resolverImportDecisions'

const resolver = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const inventory: RecordInventory = {
  knownKeys: ['data:app'],
  unsetKeys: [],
  unsupportedKeys: [],
  abiContentTypes: null,
}

describe('selectResolverInventory', () => {
  it('accepts the source resolver regardless of address casing', () => {
    expect(
      selectResolverInventory(
        { resolver: '0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', inventory },
        resolver,
      ),
    ).toEqual(inventory)
  })

  it.each([
    null,
    { resolver: null, inventory },
    { resolver, inventory: null },
    { resolver: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', inventory },
  ] as const)('rejects missing or unrelated inventory: %j', (keys) => {
    expect(selectResolverInventory(keys, resolver)).toBeNull()
  })
})

describe('getUneditableRecordWarnings', () => {
  it('returns no warning when there are no supplemental records', () => {
    expect(getUneditableRecordWarnings({})).toEqual([])
  })

  it('lists every omitted key in one warning without exposing binary values', () => {
    const warnings = getUneditableRecordWarnings({
      data: [
        { key: 'app:config', value: '0xdeadbeef' },
        { key: 'avatar', value: '0x1234' },
      ],
      interfaces: [{ interfaceId: '0x01ffc9a7', implementer: resolver }],
    })
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(
      'data:app:config, data:avatar, interface:0x01ffc9a7',
    )
    expect(warnings[0]).not.toContain('0xdeadbeef')
  })
})
