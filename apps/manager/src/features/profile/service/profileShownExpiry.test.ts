import { describe, expect, it } from 'vitest'
import {
  getProfileExpiryAncestors,
  getProfileShownExpiry,
  getRowShownExpiry,
} from './profileShownExpiry'

const dated = new Date('2030-12-02T12:00:00Z')

describe('getProfileExpiryAncestors', () => {
  it.each([
    {
      case: 'a second-level name',
      name: 'parent.eth',
      protocol: 'v2',
      expiryDate: dated,
      expected: [],
    },
    {
      case: 'a name outside .eth',
      name: 'sub.example.com',
      protocol: 'v2',
      expiryDate: dated,
      expected: [],
    },
    {
      case: 'an ENSv2 subname, every name above it nearest first',
      name: 'leaf.sub.parent.eth',
      protocol: 'v2',
      expiryDate: dated,
      expected: ['sub.parent.eth', 'parent.eth'],
    },
    {
      case: 'a subname whose protocol is not known yet, as ENSv2',
      name: 'sub.parent.eth',
      protocol: undefined,
      expiryDate: dated,
      expected: ['parent.eth'],
    },
    {
      case: 'a dated ENSv1 subname, which outlives its parent',
      name: 'leaf.sub.parent.eth',
      protocol: 'v1',
      expiryDate: dated,
      expected: [],
    },
    {
      case: 'an undated ENSv1 subname, its second-level name',
      name: 'leaf.sub.parent.eth',
      protocol: 'v1',
      expiryDate: null,
      expected: ['parent.eth'],
    },
  ] as const)('$case', ({ name, protocol, expiryDate, expected }) => {
    expect(getProfileExpiryAncestors({ name, protocol, expiryDate })).toEqual(
      expected,
    )
  })
})

describe('getProfileShownExpiry', () => {
  const own = new Date('2030-12-02T12:00:00Z')
  const parent = new Date('2027-11-26T15:38:00Z')
  const grandparent = new Date('2027-06-01T00:00:00Z')
  const read = (date: Date | null) => ({ status: 'read', date })

  it.each([
    { case: 'no names above: its own', ancestors: {}, expected: read(own) },
    {
      case: 'a parent expiring first: the parent’s',
      ancestors: { 'parent.eth': parent },
      expected: read(parent),
    },
    {
      case: 'a parent expiring later: its own',
      ancestors: { 'parent.eth': new Date('2031-01-01T00:00:00Z') },
      expected: read(own),
    },
    {
      case: 'a grandparent expiring first: the grandparent’s',
      ancestors: { 'sub.parent.eth': parent, 'parent.eth': grandparent },
      expected: read(grandparent),
    },
    {
      case: 'a non-expiring name above: its own',
      ancestors: { 'parent.eth': null },
      expected: read(own),
    },
    {
      case: 'a name above still unread: unread',
      ancestors: { 'sub.parent.eth': parent, 'parent.eth': undefined },
      expected: { status: 'unread' },
    },
  ])('$case', ({ ancestors, expected }) => {
    const entries = Object.entries<Date | null | undefined>(ancestors)
    const expiryOf = new Map(
      entries.flatMap(([name, date]) =>
        date === undefined ? [] : [[name, date] as const],
      ),
    )
    expect(
      getProfileShownExpiry(
        own,
        entries.map(([name]) => name),
        expiryOf,
      ),
    ).toEqual(expected)
  })

  it('shows the first name above to expire for a subname with no expiry of its own', () => {
    expect(
      getProfileShownExpiry(
        null,
        ['parent.eth'],
        new Map([['parent.eth', parent]]),
      ),
    ).toEqual(read(parent))
  })

  it('reads as never expiring when neither it nor any name above expires', () => {
    expect(
      getProfileShownExpiry(
        null,
        ['parent.eth'],
        new Map([['parent.eth', null]]),
      ),
    ).toEqual(read(null))
  })
})

describe('getRowShownExpiry', () => {
  const own = new Date('2030-12-02T12:00:00Z')
  const parent = new Date('2027-11-26T15:38:00Z')
  const expiryOf = new Map([['parent.eth', parent]])

  it('leaves a name with none above on its own expiry', () => {
    expect(
      getRowShownExpiry(
        { name: 'parent.eth', protocol: 'v2', expiryDate: own },
        expiryOf,
      ),
    ).toBeNull()
  })

  it('dates a subname by its parent when the parent expires first', () => {
    expect(
      getRowShownExpiry(
        { name: 'sub.parent.eth', protocol: 'v2', expiryDate: own },
        expiryOf,
      ),
    ).toEqual({ status: 'read', date: parent })
  })
})
