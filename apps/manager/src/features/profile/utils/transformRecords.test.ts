import { describe, expect, it } from 'vitest'
import { MAX_PROFILE_LINKS_RECORD_BYTES } from './linkLimits'
import {
  newEmptyProfileRecords,
  normalizeProfileRecords,
  toSavedProfileRecordsResult,
  transformProfileRecords,
  transformToServiceFormat,
} from './transformRecords'

describe('profile transformRecords utils', () => {
  it.each([
    'constructor',
    'toString',
    'valueOf',
    'hasOwnProperty',
    'isPrototypeOf',
    'propertyIsEnumerable',
    '__proto__',
  ])('preserves a %s text record without losing the profile', (key) => {
    const records = transformProfileRecords({
      texts: [
        { key, value: 'x' },
        { key: 'description', value: 'Profile remains available' },
      ],
      coins: [],
    })

    expect(records.unknown).toEqual([{ key, value: 'x' }])
    expect(records.base.description).toBe('Profile remains available')
    expect(transformToServiceFormat(records).texts).toContainEqual({
      key,
      value: 'x',
    })
  })

  describe('primary contacts record limits', () => {
    const transformPrimaryContacts = (value: string) =>
      transformProfileRecords({
        texts: [
          { key: 'domains.ens.primary-contacts', value },
          { key: 'primary-contact', value: 'phone' },
          { key: 'description', value: 'Profile remains available' },
        ],
        coins: [],
      })

    it('drops a grouped 270,000-key record before it reaches any consumer', () => {
      const value = JSON.stringify([
        ...Array(90_000).fill('email'),
        ...Array(90_000).fill('mail'),
        ...Array(90_000).fill('phone'),
      ])
      const result = transformPrimaryContacts(value)

      expect('domains.ens.primary-contacts' in result.base).toBe(false)
      expect(result.unknown).toEqual([])
      expect(result.base['primary-contact']).toBe('phone')
      expect(result.base.description).toBe('Profile remains available')
    })

    it('preserves a record at 4 KiB and drops one byte over it', () => {
      const value = '["email"]'.padEnd(4 * 1024, ' ')

      expect(
        transformPrimaryContacts(value).base['domains.ens.primary-contacts'],
      ).toBe(value)
      expect(
        transformPrimaryContacts(`${value} `).base[
          'domains.ens.primary-contacts'
        ],
      ).toBeUndefined()
    })

    it('enforces the raw UTF-8 byte limit', () => {
      const value = JSON.stringify(['email', 'é'.repeat(2042)])

      expect(new TextEncoder().encode(value)).toHaveLength(4 * 1024)
      expect(
        transformPrimaryContacts(value).base['domains.ens.primary-contacts'],
      ).toBe(value)
      expect(
        transformPrimaryContacts(`${value} `).base[
          'domains.ens.primary-contacts'
        ],
      ).toBeUndefined()
    })
  })

  describe('links record limits', () => {
    const link = { name: 'Website', url: 'https://example.com' }
    const transformLinks = (value: string) =>
      transformProfileRecords({
        texts: [
          { key: 'links', value },
          { key: 'description', value: 'Profile remains available' },
        ],
        coins: [],
      })

    it('drops a 60,000-link record without losing the rest of the profile', () => {
      const result = transformLinks(JSON.stringify(Array(60_000).fill(link)))

      expect(result.links).toHaveLength(0)
      expect(result.base.description).toBe('Profile remains available')
    })

    it('accepts the byte limit and rejects one byte over it', () => {
      const value = JSON.stringify([link]).padEnd(
        MAX_PROFILE_LINKS_RECORD_BYTES,
        ' ',
      )

      expect(transformLinks(value).links).toEqual([link])
      expect(transformLinks(`${value} `).links).toHaveLength(0)
    })

    it('enforces the UTF-8 byte limit for multibyte text', () => {
      const emptyLink = { name: '', url: link.url }
      const overhead = JSON.stringify([emptyLink]).length
      const name = 'é'.repeat(
        Math.floor((MAX_PROFILE_LINKS_RECORD_BYTES - overhead) / 2),
      )
      const value = JSON.stringify([{ ...emptyLink, name }]).padEnd(
        MAX_PROFILE_LINKS_RECORD_BYTES - name.length,
        ' ',
      )

      expect(new TextEncoder().encode(value)).toHaveLength(
        MAX_PROFILE_LINKS_RECORD_BYTES,
      )
      expect(transformLinks(value).links).toEqual([{ ...emptyLink, name }])
      expect(transformLinks(`${value} `).links).toHaveLength(0)
    })

    it.each([4, 51, 75])(
      'preserves all %i links when editing a visible link',
      (count) => {
        const links = Array.from({ length: count }, (_, i) => ({
          name: `Link ${i}`,
          url: `https://example.com/${i}`,
        }))
        const records = transformLinks(JSON.stringify(links))
        const updatedLink = {
          name: 'Updated website',
          url: 'https://updated.example.com',
        }

        expect(records.links).toEqual(links)

        const editedRecords = normalizeProfileRecords({
          ...records,
          links: records.links.map((item, index) =>
            index === 0 ? updatedLink : item,
          ),
        })
        const savedLinks = transformToServiceFormat(editedRecords).texts.find(
          ({ key }) => key === 'links',
        )

        expect(savedLinks?.value).toBe(
          JSON.stringify([updatedLink, ...links.slice(1)]),
        )
        expect(records.links).toEqual(links)
      },
    )

    it('preserves valid links after invalid entries beyond the preview limit', () => {
      const lastLink = {
        name: 'Beyond preview limit',
        url: 'https://other.example',
      }
      const links = [
        link,
        ...Array(50).fill({ name: 'Bad', url: 'data:bad' }),
        lastLink,
      ]

      expect(transformLinks(JSON.stringify(links)).links).toEqual([
        link,
        lastLink,
      ])
    })

    it('preserves links across repeated links records', () => {
      const result = transformProfileRecords({
        texts: [
          {
            key: 'links',
            value: JSON.stringify(Array(50).fill(link)),
          },
          { key: 'links', value: JSON.stringify([link, link]) },
          { key: 'links', value: JSON.stringify([link]) },
        ],
        coins: [],
      })

      expect(result.links).toEqual(Array(53).fill(link))
    })
  })

  describe('newEmptyProfileRecords', () => {
    it('should create empty profile records with all sections', () => {
      const records = newEmptyProfileRecords()

      expect(records.base).toEqual({})
      expect(records.addresses).toEqual([])
      expect(records.links).toEqual([])
      expect(records.unknown).toEqual([])
    })

    it('should have empty arrays for all section types', () => {
      const records = newEmptyProfileRecords()

      expect(Array.isArray(records.addresses)).toBe(true)
      expect(Array.isArray(records.links)).toBe(true)
      expect(Array.isArray(records.unknown)).toBe(true)
    })

    it('should create a new object each time', () => {
      const records1 = newEmptyProfileRecords()
      const records2 = newEmptyProfileRecords()

      expect(records1).not.toBe(records2)
      expect(records1.base).not.toBe(records2.base)
      expect(records1.addresses).not.toBe(records2.addresses)
    })
  })

  describe('transformToServiceFormat', () => {
    it('should transform empty records to service format', () => {
      const records = newEmptyProfileRecords()
      const result = transformToServiceFormat(records)

      expect(result.texts).toEqual([])
      expect(result.coins).toEqual([])
    })

    it('should transform base records to texts', () => {
      const records = {
        ...newEmptyProfileRecords(),
        base: {
          description: 'Test description',
          avatar: 'https://example.com/avatar.png',
          'primary-contact': 'email',
          'domains.ens.primary-contacts': JSON.stringify([
            'email',
            'com.twitter',
            'mail',
          ]),
        },
      }

      const result = transformToServiceFormat(records)

      expect(result.texts).toContainEqual({
        key: 'description',
        value: 'Test description',
      })
      expect(result.texts).toContainEqual({
        key: 'avatar',
        value: 'https://example.com/avatar.png',
      })
      expect(result.texts).toContainEqual({
        key: 'primary-contact',
        value: 'email',
      })
      expect(result.texts).toContainEqual({
        key: 'domains.ens.primary-contacts',
        value: JSON.stringify(['email', 'com.twitter', 'mail']),
      })
    })

    it('should transform primary contact text records to base records', () => {
      const result = transformProfileRecords({
        texts: [
          { key: 'primary-contact', value: 'com.twitter' },
          {
            key: 'domains.ens.primary-contacts',
            value: JSON.stringify(['com.twitter', 'email', 'mail']),
          },
        ],
        coins: [],
      })

      expect(result.base['primary-contact']).toBe('com.twitter')
      expect(result.base['domains.ens.primary-contacts']).toBe(
        JSON.stringify(['com.twitter', 'email', 'mail']),
      )
      expect(result.unknown).toEqual([])
    })

    it.each(['ipfs://QmBad', 'javascript:alert(1)'])(
      'should safely parse links JSON and drop an unsafe %s entry from the chain',
      (unsafeUrl) => {
        const result = transformProfileRecords({
          texts: [
            {
              key: 'links',
              value: JSON.stringify([
                { name: 'ok', url: 'https://good.com' },
                { name: 'unsafe', url: unsafeUrl },
                { name: 'also ok', url: 'https://also.good.com' },
              ]),
            },
          ],
          coins: [],
        })

        expect(result.links).toEqual([
          { name: 'ok', url: 'https://good.com' },
          { name: 'also ok', url: 'https://also.good.com' },
        ])
        expect(result.unknown).toEqual([])
      },
    )

    it('should not throw and should drop all when links JSON is malformed', () => {
      const result = transformProfileRecords({
        texts: [{ key: 'links', value: 'not-json' }],
        coins: [],
      })

      expect(result.links).toEqual([])
    })

    it('should transform addresses to coins', () => {
      const records = {
        ...newEmptyProfileRecords(),
        addresses: [
          { coinType: 60, value: '0x1234567890abcdef' },
          { coinType: 0, value: '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa' },
        ],
      }

      const result = transformToServiceFormat(records)

      expect(result.coins).toContainEqual({
        coinType: 60,
        value: '0x1234567890abcdef',
      })
      expect(result.coins).toContainEqual({
        coinType: 0,
        value: '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa',
      })
    })

    it('should filter out empty address values', () => {
      const records = {
        ...newEmptyProfileRecords(),
        addresses: [
          { coinType: 60, value: '0x1234567890abcdef' },
          { coinType: 0, value: '' },
          { coinType: 1, value: '   ' },
        ],
      }

      const result = transformToServiceFormat(records)

      expect(result.coins).toHaveLength(1)
      expect(result.coins[0]).toEqual({
        coinType: 60,
        value: '0x1234567890abcdef',
      })
    })

    it('should transform links to JSON string', () => {
      const records = {
        ...newEmptyProfileRecords(),
        links: [
          { name: 'Website', url: 'https://example.com' },
          { name: 'Blog', url: 'https://blog.example.com' },
        ],
      }

      const result = transformToServiceFormat(records)

      const linksText = result.texts.find((t) => t.key === 'links')
      expect(linksText).toBeDefined()
      expect(linksText?.value).toBe(JSON.stringify(records.links))
    })

    it('should reject javascript:/data: links at transform time via normalize', () => {
      const records = {
        ...newEmptyProfileRecords(),
        links: [
          { name: 'bad', url: 'javascript:alert(1)' },
          { name: 'ok', url: 'https://good.com' },
        ],
      }

      const result = transformToServiceFormat(records)

      const linksText = result.texts.find((t) => t.key === 'links')
      expect(linksText).toBeDefined()
      const parsed = JSON.parse(linksText!.value)
      expect(parsed).toHaveLength(1)
      expect(parsed[0].url).toBe('https://good.com')
    })

    it('should omit empty links from the JSON string', () => {
      const records = {
        ...newEmptyProfileRecords(),
        links: [
          { name: 'Website', url: 'https://example.com' },
          { name: '', url: '' },
          { name: '   ', url: '   ' },
        ],
      }

      const result = transformToServiceFormat(records)

      const linksText = result.texts.find((t) => t.key === 'links')
      expect(linksText?.value).toBe(
        JSON.stringify([{ name: 'Website', url: 'https://example.com' }]),
      )
    })

    it('should not include links when array is empty', () => {
      const records = {
        ...newEmptyProfileRecords(),
        links: [],
      }

      const result = transformToServiceFormat(records)

      const linksText = result.texts.find((t) => t.key === 'links')
      expect(linksText).toBeUndefined()
    })

    it('should not include links when every link is empty', () => {
      const records = {
        ...newEmptyProfileRecords(),
        links: [{ name: '', url: '' }],
      }

      const result = transformToServiceFormat(records)

      const linksText = result.texts.find((t) => t.key === 'links')
      expect(linksText).toBeUndefined()
    })

    it('should transform unknown records', () => {
      const records = {
        ...newEmptyProfileRecords(),
        unknown: [
          { key: 'custom.field', value: 'custom value' },
          { key: 'another.custom', value: 'another value' },
        ],
      }

      const result = transformToServiceFormat(records)

      expect(result.texts).toContainEqual({
        key: 'custom.field',
        value: 'custom value',
      })
      expect(result.texts).toContainEqual({
        key: 'another.custom',
        value: 'another value',
      })
    })

    it('should combine all text types', () => {
      const records = {
        ...newEmptyProfileRecords(),
        base: {
          description: 'Test',
        },
        unknown: [{ key: 'custom', value: 'value' }],
        links: [{ name: 'Link', url: 'https://example.com' }],
      }

      const result = transformToServiceFormat(records)

      expect(result.texts.length).toBeGreaterThanOrEqual(3)
    })

    it('should handle null and undefined values gracefully', () => {
      const records = {
        ...newEmptyProfileRecords(),
        addresses: [
          { coinType: 60, value: '0x1234' },
          { coinType: 0, value: null as unknown as string },
          { coinType: 1, value: undefined as unknown as string },
        ],
      }

      const result = transformToServiceFormat(records)

      expect(result.coins).toHaveLength(1)
    })
  })

  describe('toSavedProfileRecordsResult', () => {
    it('shows every saved record and drops the cleared ones', () => {
      const saved = {
        ...newEmptyProfileRecords(),
        base: { description: 'Saved bio', location: '' },
        social: [{ key: 'com.discord', value: 'saved' }],
        addresses: [
          { coinType: 60, value: '0x1111111111111111111111111111111111111111' },
          { coinType: 2147483785, value: '' },
        ],
        unknown: [{ key: 'org.example', value: 'custom' }],
        contentHash: '',
        resolverAddress: '0x2222222222222222222222222222222222222222' as const,
      }

      const result = toSavedProfileRecordsResult(saved)

      expect(result).toEqual({
        texts: [
          { key: 'com.discord', value: 'saved' },
          { key: 'description', value: 'Saved bio' },
          { key: 'org.example', value: 'custom' },
        ],
        coins: [
          { coinType: 60, value: '0x1111111111111111111111111111111111111111' },
        ],
        contentHash: undefined,
        abi: undefined,
        resolverAddress: '0x2222222222222222222222222222222222222222',
      })
      expect(transformProfileRecords(result)).toEqual({
        ...saved,
        base: { description: 'Saved bio' },
        addresses: [saved.addresses[0]],
        contentHash: undefined,
      })
    })

    it('keeps the agent-registration records the save left untouched', () => {
      const agentKey =
        'agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][19151]'
      const shown = transformProfileRecords({
        texts: [{ key: agentKey, value: '1' }],
        coins: [],
      })

      const result = toSavedProfileRecordsResult(shown)

      expect(result.texts).toEqual([{ key: agentKey, value: '1' }])
      expect(transformProfileRecords(result).agentRegistrations).toEqual(
        shown.agentRegistrations,
      )
    })
  })

  describe('normalizeProfileRecords', () => {
    it('should remove fully empty links without changing other records', () => {
      const records = {
        ...newEmptyProfileRecords(),
        base: { description: 'Test' },
        links: [
          { name: 'Website', url: 'https://example.com' },
          { name: '', url: '' },
        ],
      }

      const normalized = normalizeProfileRecords(records)

      expect(normalized).toEqual({
        ...records,
        links: [{ name: 'Website', url: 'https://example.com' }],
      })
    })

    it('should drop unsafe scheme links (javascript:/data:) during normalize', () => {
      const records = {
        ...newEmptyProfileRecords(),
        links: [
          { name: 'ok', url: 'https://good.com' },
          { name: 'bad', url: 'javascript:alert(1)' },
          { name: 'data', url: 'data:text/html,hi' },
        ],
      }

      const normalized = normalizeProfileRecords(records)

      expect(normalized.links).toEqual([
        { name: 'ok', url: 'https://good.com' },
      ])
    })

    it('should save bare domain links with https://', () => {
      const records = {
        ...newEmptyProfileRecords(),
        links: [
          { name: 'Site', url: ' asdfdf4t4.com/blog?a=1#top ' },
          { name: 'Plain', url: 'http://example.com' },
        ],
      }

      const normalized = normalizeProfileRecords(records)

      expect(normalized.links).toEqual([
        { name: 'Site', url: 'https://asdfdf4t4.com/blog?a=1#top' },
        { name: 'Plain', url: 'http://example.com' },
      ])
    })

    it('should remove empty address drafts without changing filled addresses', () => {
      const records = {
        ...newEmptyProfileRecords(),
        addresses: [
          { coinType: 60, value: '0x1234567890abcdef' },
          { coinType: 0, value: '' },
          { coinType: 501, value: '   ' },
        ],
      }

      const normalized = normalizeProfileRecords(records)

      expect(normalized.addresses).toEqual([
        { coinType: 60, value: '0x1234567890abcdef' },
      ])
    })

    it('preserves resolver-valued social records while preparing a save', () => {
      const records = {
        ...newEmptyProfileRecords(),
        social: [
          { key: 'com.linkedin', value: 'https://www.linkedin.com/in/ebeau/' },
          { key: 'com.twitter', value: '@ensdomains' },
          { key: 'org.telegram', value: 'https://t.me/ensdomains' },
        ],
      }

      const normalized = normalizeProfileRecords(records)

      expect(normalized.social).toEqual([
        { key: 'com.linkedin', value: 'https://www.linkedin.com/in/ebeau/' },
        { key: 'com.twitter', value: '@ensdomains' },
        { key: 'org.telegram', value: 'https://t.me/ensdomains' },
      ])
    })
  })

  describe('agent-registration records', () => {
    // ERC-7930 encoded mainnet (chain ID 1) address for the known 8004.eth
    // registry 0x8004a169fb4a3325136eb29fa0ceb6d2e539a432.
    const KNOWN_REGISTRY_HEX =
      '0x00010000010114' + '8004a169fb4a3325136eb29fa0ceb6d2e539a432'
    const agentKey = `agent-registration[${KNOWN_REGISTRY_HEX}][19151]`

    it('should start with an empty agentRegistrations array', () => {
      expect(newEmptyProfileRecords().agentRegistrations).toEqual([])
    })

    it('should route a valid agent-registration record to agentRegistrations', () => {
      const result = transformProfileRecords({
        texts: [{ key: agentKey, value: '1' }],
        coins: [],
      })

      expect(result.agentRegistrations).toHaveLength(1)
      expect(result.agentRegistrations[0]).toMatchObject({
        key: agentKey,
        value: '1',
        agentId: '19151',
        chainId: 1,
        registryAddress: '0x8004a169fb4a3325136eb29fa0ceb6d2e539a432',
        registryDisplayName: '8004.eth',
      })
      // Must not leak into the generic `unknown` bucket.
      expect(result.unknown).toEqual([])
    })

    it('should fall back to unknown for an invalid agent-registration record', () => {
      const badKey = 'agent-registration[invalid][123]'
      const result = transformProfileRecords({
        texts: [{ key: badKey, value: '1' }],
        coins: [],
      })

      expect(result.agentRegistrations).toEqual([])
      expect(result.unknown).toEqual([{ key: badKey, value: '1' }])
    })

    it('should keep standard records working alongside an agent record', () => {
      const result = transformProfileRecords({
        texts: [
          { key: 'description', value: 'hello' },
          { key: 'com.twitter', value: 'ensdomains' },
          { key: agentKey, value: '1' },
        ],
        coins: [],
      })

      expect(result.base.description).toBe('hello')
      expect(result.social).toContainEqual({
        key: 'com.twitter',
        value: 'ensdomains',
      })
      expect(result.agentRegistrations).toHaveLength(1)
      expect(result.agentRegistrations[0]?.agentId).toBe('19151')
    })
  })
})
