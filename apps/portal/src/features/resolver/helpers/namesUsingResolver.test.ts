import { describe, expect, it } from 'vitest'
import type { ResolverNode } from '@/features/resolver/hooks/useResolverOverview'
import { namesUsingResolver } from './namesUsingResolver'

const THIS = '0x1111111111111111111111111111111111111111'
const OTHER = '0x2222222222222222222222222222222222222222'

const node = (name: string, resolver: string | null): ResolverNode => ({
  id: name,
  name,
  owner: null,
  resolver: resolver === null ? null : { id: resolver, address: resolver },
})

describe('namesUsingResolver', () => {
  it('keeps only names whose current resolver is this one, in any letter case', () => {
    expect(
      namesUsingResolver(
        [
          node('this.eth', THIS.toUpperCase().replace('0X', '0x')),
          node('moved.eth', OTHER),
          node('unset.eth', null),
        ],
        THIS,
      ).map(({ name }) => name),
    ).toEqual(['this.eth'])
  })

  it('returns nothing when no name uses the resolver', () => {
    expect(namesUsingResolver([node('moved.eth', OTHER)], THIS)).toEqual([])
  })
})
