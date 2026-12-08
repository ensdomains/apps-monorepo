import { describe, expect, it } from 'vitest'
import {
  MAX_PUSH_PLAINTEXT_BYTES,
  pushPlaintextBytes,
} from '../push-encryption.js'
import { pushTemplates } from './push'

const renderExpiry = (stage: 'expiry-1d' | 'premium-start') => (name: string) =>
  pushTemplates['name-expiry']({
    name,
    expiryDate: Date.now() + 86_400_000,
    isOwner: true,
    watchReason: 'owned',
    stage,
  })

const renderWithName = {
  'name-expiry renewal': renderExpiry('expiry-1d'),
  'name-expiry premium': renderExpiry('premium-start'),
  'name-transferred': (name: string) =>
    pushTemplates['name-transferred']({
      name,
      txHash: '0xabc',
      to: '0x1234567890abcdef1234567890abcdef12345678',
    }),
}

describe('pushTemplates', () => {
  it('uses relative Manager paths for notification destinations', () => {
    const expiry = pushTemplates['name-expiry']({
      name: 'helgesson.eth',
      expiryDate: Date.now() + 86_400_000,
      isOwner: true,
      watchReason: 'owned',
      stage: 'expiry-1d',
    })
    const transferred = pushTemplates['name-transferred']({
      name: 'helgesson.eth',
      txHash: '0xabc',
      to: '0x1234567890abcdef1234567890abcdef12345678',
    })

    expect(expiry.data?.url).toBe('/renew/helgesson.eth')
    expect(transferred.data?.url).toBe('/helgesson.eth')
  })

  it.each(Object.entries(renderWithName))(
    '%s keeps a long name that fits whole',
    (_, render) => {
      const name = `${'a'.repeat(300)}.eth`
      const notification = render(name)

      expect(notification.data?.name).toBe(name)
      expect(notification.data?.url).toContain(name)
    },
  )

  it.each(Object.entries(renderWithName))(
    '%s shortens a name too long to send and links home',
    (_, render) => {
      const notification = render(`${'😀'.repeat(2000)}.eth`)
      const shortName = `${'😀'.repeat(63)}…`

      expect(pushPlaintextBytes(notification)).toBeLessThanOrEqual(
        MAX_PUSH_PLAINTEXT_BYTES,
      )
      expect(notification.body).toContain(shortName)
      expect(notification.data?.name).toBe(shortName)
      expect(notification.data?.url).toBe('/')
    },
  )

  it.each(Object.entries(renderWithName))(
    '%s keeps separate tags for shortened names that share a prefix',
    (_, render) => {
      const first = render(`${'😀'.repeat(2000)}a.eth`)
      const second = render(`${'😀'.repeat(2000)}b.eth`)

      expect(first.body).toBe(second.body)
      expect(first.tag).not.toBe(second.tag)
    },
  )
})
