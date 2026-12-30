import { encodeLabelhash } from '@ensdomains/ensjs/utils'
import { labelhash, namehash, zeroHash } from 'viem'
import { describe, expect, it } from 'vitest'
import { isSharedRegistry } from './sharedRegistry'

const filedUnder = (name: string) => ({
  name,
  namehash: name ? namehash(name) : zeroHash,
})

describe('isSharedRegistry', () => {
  it.each([
    ['a registry bigname has not indexed', 'salmon.eth', null, false],
    [
      'a registry filed under this name',
      'salmon.eth',
      filedUnder('salmon.eth'),
      false,
    ],
    [
      'a registry filed under this name, spelled by its labelhash',
      `${encodeLabelhash(labelhash('salmon'))}.eth`,
      filedUnder('salmon.eth'),
      false,
    ],
    ['a registry filed under no name', 'salmon.eth', filedUnder(''), false],
    [
      'a registry filed under another name',
      'salmon.eth',
      filedUnder('anchovy.eth'),
      true,
    ],
  ])('%s', (_, name, registry, expected) => {
    expect(isSharedRegistry(name, registry)).toBe(expected)
  })
})
