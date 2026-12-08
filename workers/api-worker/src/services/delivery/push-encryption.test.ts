import { describe, expect, it } from 'vitest'
import { OTHER_PUSH_KEYS, PUSH_KEYS } from '#test-utils/push.js'
import { hasValidPushKeys } from './push-encryption.js'

const toBase64 = (value: string) =>
  `${value.replaceAll('-', '+').replaceAll('_', '/')}=`

const pointBytes = (value: string) =>
  Uint8Array.from(atob(toBase64(value)), (char) => char.charCodeAt(0))

const encodePoint = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')

const withByte = (index: number, map: (byte: number) => number) =>
  encodePoint(
    Uint8Array.from(pointBytes(PUSH_KEYS.p256dh), (byte, i) =>
      i === index ? map(byte) : byte,
    ),
  )

describe('hasValidPushKeys', () => {
  it.each([
    ['browser base64url keys', PUSH_KEYS],
    ['another key pair', OTHER_PUSH_KEYS],
    [
      'standard base64 with padding',
      { auth: `${PUSH_KEYS.auth}==`, p256dh: toBase64(PUSH_KEYS.p256dh) },
    ],
  ])('accepts %s', (_, keys) => {
    expect(hasValidPushKeys(keys)).toBe(true)
  })

  it.each([
    ['short placeholder keys', { auth: 'AAAA', p256dh: 'AAAA' }],
    ['a 15-byte auth secret', { ...PUSH_KEYS, auth: 'DeSUQfpCEuHXEeDq_OLs' }],
    [
      'a 17-byte auth secret',
      { ...PUSH_KEYS, auth: `${PUSH_KEYS.auth.slice(0, -2)}GQA` },
    ],
    [
      'auth that is not base64',
      { ...PUSH_KEYS, auth: 'not base64!!!!!!!!!!!!' },
    ],
    ['a compressed point', { ...PUSH_KEYS, p256dh: withByte(0, () => 0x02) }],
    [
      'a point off the curve',
      { ...PUSH_KEYS, p256dh: withByte(64, (byte) => byte ^ 1) },
    ],
    [
      'a curve point whose x is encoded above the field prime',
      {
        ...PUSH_KEYS,
        p256dh:
          'BP____8AAAABAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAERZJDuapYGAb-kTvOmYF63hHKUDxk2aPFM0FcCDJI-8w',
      },
    ],
    [
      'a truncated point',
      { ...PUSH_KEYS, p256dh: PUSH_KEYS.p256dh.slice(0, -4) },
    ],
    [
      'a p256dh of one base64 character too many',
      { ...PUSH_KEYS, p256dh: `${PUSH_KEYS.p256dh}A` },
    ],
  ])('rejects %s', (_, keys) => {
    expect(hasValidPushKeys(keys)).toBe(false)
  })
})
