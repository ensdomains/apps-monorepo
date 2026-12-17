import { createSetForwardResolutionRequest } from '@ens-apps/l2-primary/utils'
import { defaultReverseRegistrarSetNameSnippet } from '@ensdomains/ensjs-abi/defaultReverseRegistrar'
import { reverseRegistrarSetNameSnippet } from '@ensdomains/ensjs-abi/reverseRegistrar'
import { decodeFunctionData, namehash } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  type BuildPrimaryNameIntentParameters,
  buildPrimaryNameIntent,
} from './primaryNameIntents'

const FROM = '0x1111111111111111111111111111111111111111'
const RESOLVER = '0x2222222222222222222222222222222222222222'
const DEFAULT_REVERSE_REGISTRAR = '0x3333333333333333333333333333333333333333'
const ADDR_REVERSE_REGISTRAR = '0x4444444444444444444444444444444444444444'

const FORWARD_REQUEST = createSetForwardResolutionRequest({
  name: 'alice.eth',
  coinType: 60,
  resolverAddress: RESOLVER,
  targetAddress: FROM,
})

const build = (overrides: Partial<BuildPrimaryNameIntentParameters>) => {
  const { request } = buildPrimaryNameIntent({
    call: 'default-reverse',
    name: 'alice.eth',
    from: FROM,
    chainId: 11155111,
    forwardRequest: FORWARD_REQUEST,
    defaultReverseRegistrar: DEFAULT_REVERSE_REGISTRAR,
    addrReverseRegistrar: ADDR_REVERSE_REGISTRAR,
    ...overrides,
  })
  if (request.type !== 'eoa') throw new Error('Expected an EOA request')
  return request
}

describe('buildPrimaryNameIntent', () => {
  it('points the name at the sender on its resolver', () => {
    const request = build({ call: 'forward' })
    expect(request.to).toBe(RESOLVER)
    expect(
      decodeFunctionData({
        abi: FORWARD_REQUEST.abi,
        data: request.data ?? '0x',
      }).args,
    ).toEqual([namehash('alice.eth'), 60n, FROM])
  })

  it.each([
    [
      'default-reverse',
      DEFAULT_REVERSE_REGISTRAR,
      defaultReverseRegistrarSetNameSnippet,
    ],
    ['addr-reverse', ADDR_REVERSE_REGISTRAR, reverseRegistrarSetNameSnippet],
  ] as const)('sends %s setName to its registrar', (call, to, abi) => {
    const request = build({ call })
    expect(request.to).toBe(to)
    expect(
      decodeFunctionData({ abi, data: request.data ?? '0x' }).args,
    ).toEqual(['alice.eth'])
  })

  it.each<[string, Partial<BuildPrimaryNameIntentParameters>]>([
    [
      'the forward request is missing',
      { call: 'forward', forwardRequest: null },
    ],
    [
      'the network has no addr.reverse registrar',
      { call: 'addr-reverse', addrReverseRegistrar: undefined },
    ],
  ])('refuses when %s', (_, overrides) => {
    expect(() => build(overrides)).toThrow()
  })
})
