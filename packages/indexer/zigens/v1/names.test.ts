import { labelhash, namehash, zeroAddress } from 'viem'
import { expect, it } from 'vitest'
import { toV1BoundName } from './names'

const resolver = '0x1111111111111111111111111111111111111111'
const encoded = (label: string) => `[${labelhash(label).slice(2)}]`
const binding = (name: string | null, id: string) => ({
  id,
  name,
  owner: { id: resolver },
  registrant: null,
  wrappedOwner: null,
  resolver: { address: resolver },
  parent: null,
  labelhash: null,
})

it.each([
  ['AbC.eth', `${encoded('AbC')}.eth`],
  ['sub.BAD.eth', `sub.${encoded('BAD')}.eth`],
  ['a b.eth', `${encoded('a b')}.eth`],
  [`${encoded('AbC')}.eth`, `${encoded('AbC')}.eth`],
] as const)('preserves the node when linking %s', (name, expected) => {
  const id = namehash(name)
  expect(toV1BoundName(binding(name, id), resolver, zeroAddress)?.name).toBe(
    expected,
  )
  expect(namehash(expected)).toBe(id)
})

it('reconstructs an unknown label from its parent and label hash', () => {
  const id = namehash('unknown.eth')
  const domain = {
    ...binding(null, id),
    parent: { id: namehash('eth'), name: 'eth' },
    labelhash: labelhash('unknown'),
  }
  expect(toV1BoundName(domain, resolver, zeroAddress)?.name).toBe(
    `${encoded('unknown')}.eth`,
  )
})

it('retains the original spelling alongside a verified route', () => {
  expect(
    toV1BoundName(binding('zZ.eth', namehash('zZ.eth')), resolver, zeroAddress),
  ).toMatchObject({
    name: `${encoded('zZ')}.eth`,
    displayName: 'zZ.eth',
  })
})

it.each([null, 'another.eth'])(
  'keeps the node without linking an unverifiable path: %s',
  (name) => {
    expect(
      toV1BoundName(
        binding(name, namehash('actual.eth')),
        resolver,
        zeroAddress,
      ),
    ).toEqual({
      name: namehash('actual.eth'),
      namehash: namehash('actual.eth'),
      owner: resolver,
    })
  },
)
