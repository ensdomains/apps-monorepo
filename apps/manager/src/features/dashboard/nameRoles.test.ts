import { describe, expect, it } from 'vitest'
import { toNameRoles } from './nameRoles'

describe('toNameRoles', () => {
  it.each([
    ['v1', ['owner'], ['owner']],
    ['v1', ['owner', 'manager'], ['owner', 'manager']],
    ['v1', ['role_holder'], ['manager']],
    ['v2', ['owner'], ['owner']],
    ['v2', ['owner', 'role_holder'], ['owner', 'roles']],
    ['v2', ['role_holder'], ['roles']],
    ['v2', ['manager'], ['roles']],
    ['v2', [], []],
  ] as const)('%s %j -> %j', (protocol, relations, roles) => {
    expect(toNameRoles(relations, protocol)).toEqual(roles)
  })
})
