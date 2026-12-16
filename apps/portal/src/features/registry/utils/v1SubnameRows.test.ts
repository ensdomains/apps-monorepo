import { labelhash } from 'viem'
import { describe, expect, it } from 'vitest'
import type { SubnamesPage } from '@/features/profile/hooks/useSubnames'
import { hasV1Subnames } from './v1SubnameRows'

const page = (...protocols: readonly ('v1' | 'v2' | null)[]): SubnamesPage => ({
  subnames: protocols.map((protocol, index) => ({
    name: `sub${index}.parent.eth`,
    labelName: `sub${index}`,
    labelhash: labelhash(`sub${index}`),
    owner: '0x0000000000000000000000000000000000000011',
    protocol,
    v1Wrapping: null,
    isInOldRegistry: false,
    subnameCount: 0,
  })),
  totalCount: protocols.length,
  nextCursor: null,
})

// WEB-2345: a deleted V1 name lists the V1 subnames bigname still has under it.
describe('hasV1Subnames', () => {
  it.each([
    ['no pages', [], false],
    ['an empty page', [page()], false],
    ['only V2 or unknown-era subnames', [page('v2', null)], false],
    ['a V1 subname among others', [page('v2', 'v1')], true],
    ['a V1 subname on a later page', [page('v2'), page('v1')], true],
  ])('answers for %s', (_, pages, expected) => {
    expect(hasV1Subnames(pages)).toBe(expected)
  })
})
