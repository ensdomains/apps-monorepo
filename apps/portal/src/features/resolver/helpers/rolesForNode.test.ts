import { describe, expect, it } from 'vitest'
import type { ResolverRole } from '../hooks/useResolverOverview'
import { rolesForNode } from './rolesForNode'

const role = (overrides: Partial<ResolverRole>): ResolverRole => ({
  account: '0x1111111111111111111111111111111111111111',
  resource: '1',
  roleBitmap: '1',
  blockNumber: 1,
  transactionHash: null,
  timestamp: null,
  name: null,
  ...overrides,
})

describe('rolesForNode', () => {
  it('does not assign a known legacy spelling to its lowercase sibling', () => {
    const lower = { name: 'zz.eth' }
    const legacy = { name: `[${'1'.repeat(64)}].eth`, displayName: 'zZ.eth' }
    const scoped = role({ name: lower.name })
    expect(
      rolesForNode([role({ name: legacy.displayName }), scoped], lower, [
        lower,
        legacy,
      ]),
    ).toEqual([scoped])
  })
  it('matches legacy spellings without merging distinct nodes differing in case', () => {
    const scoped = role({ name: 'zZ.eth' })
    expect(
      rolesForNode([scoped, role({ name: 'zz.eth' })], {
        name: `[${'1'.repeat(64)}].eth`,
        displayName: 'zZ.eth',
      }),
    ).toEqual([scoped])
  })
  it('keeps the grants scoped to the node, whatever their resource', () => {
    const scoped = role({ name: 'Alice.eth', resource: '123' })
    const other = role({ name: 'bob.eth' })
    const unscoped = role({ name: null, resource: null })

    expect(
      rolesForNode([scoped, other, unscoped], { name: 'alice.eth' }),
    ).toEqual([scoped])
  })
})
