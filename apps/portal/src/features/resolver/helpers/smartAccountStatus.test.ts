import { describe, expect, it } from 'vitest'
import { toSmartAccountStatus } from './smartAccountStatus'

const OWNER = '0x1111111111111111111111111111111111111111'

describe('toSmartAccountStatus', () => {
  it.each([
    [{ isSuccess: true, data: OWNER }, 'smart-account'],
    [{ isSuccess: true, data: null }, 'not-smart-account'],
    [{ isSuccess: false, data: undefined }, 'unknown'],
    [{ isSuccess: true, data: undefined }, 'unknown'],
  ] as const)('reads %o as %s', (read, status) => {
    expect(toSmartAccountStatus(read)).toBe(status)
  })
})
