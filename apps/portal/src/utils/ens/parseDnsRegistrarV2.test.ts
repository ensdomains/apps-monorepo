import { zeroAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import { parseDnsRegistrarV2 } from './parseDnsRegistrarV2'

const REGISTRAR = '0x084462610A20eFbDB686b30fe587ecA0E234D2EF'

describe('parseDnsRegistrarV2', () => {
  it.each([undefined, ''])('keeps the v1 import for %j', (value) => {
    expect(parseDnsRegistrarV2(value)).toBeNull()
  })

  it('returns a valid address', () => {
    expect(parseDnsRegistrarV2(REGISTRAR)).toBe(REGISTRAR)
  })

  it.each(['dns.eth', zeroAddress, REGISTRAR.slice(0, -1)])(
    'throws for %s',
    (value) => {
      expect(() => parseDnsRegistrarV2(value)).toThrow('VITE_DNS_REGISTRAR_V2')
    },
  )
})
