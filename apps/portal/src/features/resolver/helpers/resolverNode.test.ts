import { labelhash, namehash } from 'viem'
import { expect, it } from 'vitest'
import { hasNodeName, matchesNode } from './resolverNode'

const id = namehash('zZ.eth')
const name = `[${labelhash('zZ').slice(2)}].eth`
const node = { id, name, displayName: 'zZ.eth' }

it('finds a legacy node by spelling, route or node hash', () => {
  expect(hasNodeName(node)).toBe(true)
  for (const term of ['zZ.eth', 'ZZ', name, id])
    expect(matchesNode(node, term)).toBe(true)
  expect(matchesNode(node, 'another.eth')).toBe(false)
})

it('keeps hash-only nodes searchable without name actions', () => {
  const unnamed = { id, name: id }
  expect(matchesNode(unnamed, id)).toBe(true)
  expect(hasNodeName(unnamed)).toBe(false)
})
