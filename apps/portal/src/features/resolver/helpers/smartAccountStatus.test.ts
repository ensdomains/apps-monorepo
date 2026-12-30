import { describe, expect, it } from 'vitest'
import { toSmartAccountStatus } from './smartAccountStatus'

const OWNER = '0x1111111111111111111111111111111111111111'

describe('toSmartAccountStatus', () => {
  it.each([
    [{ isSuccess: true, isError: false, data: OWNER }, 'smart-account'],
    [{ isSuccess: true, isError: false, data: null }, 'not-smart-account'],
    [{ isSuccess: false, isError: false, data: undefined }, 'checking'],
    [{ isSuccess: true, isError: false, data: undefined }, 'checking'],
    [{ isSuccess: false, isError: true, data: undefined }, 'unknown'],
  ] as const)('reads %o as %s', (read, status) => {
    expect(toSmartAccountStatus(read)).toBe(status)
  })
})
