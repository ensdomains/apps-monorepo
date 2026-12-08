import {
  type Address,
  encodeAbiParameters,
  encodeErrorResult,
  type Hex,
  parseAbi,
} from 'viem'
import { describe, expect, it } from 'vitest'
import { selectReadRecords, selectRecordFromRead } from './profileRecordRead'

const shown = { key: 'com.instagram', value: 'shown' }
const decodeText = (data: Hex) =>
  data === '0x' ? null : { key: 'com.instagram', value: 'read' }
const failed = {
  success: false,
  returnData: encodeErrorResult({
    abi: parseAbi(['error Error(string)']),
    errorName: 'Error',
    args: ['temporary RPC failure'],
  }),
}
const gatewayRejection = (status: number) => ({
  success: false,
  returnData: encodeErrorResult({
    abi: parseAbi(['error HttpError(uint16 status, string message)']),
    errorName: 'HttpError',
    args: [status, 'HTTP request failed.'],
  }),
})

describe('selectRecordFromRead', () => {
  it.each([
    {
      state: 'a successful read uses the chain value',
      item: {
        success: true,
        returnData: encodeAbiParameters([{ type: 'string' }], ['read']),
      },
      isSameResolver: true,
      result: {
        source: 'chain',
        record: { key: 'com.instagram', value: 'read' },
      },
    },
    {
      state: 'a successful empty read drops the record',
      item: { success: true, returnData: '0x' as Hex },
      isSameResolver: true,
      result: { source: 'chain', record: null },
    },
    {
      state: 'a failed read keeps what the same resolver showed',
      item: failed,
      isSameResolver: true,
      result: { source: 'shown', record: shown },
    },
    {
      state: 'a failed read does not keep another resolver’s value',
      item: failed,
      isSameResolver: false,
      result: { source: 'chain', record: null },
    },
    {
      state: 'a revert with no reason does not know the name',
      item: { success: false, returnData: '0x' as Hex },
      isSameResolver: true,
      result: { source: 'chain', record: null },
    },
    {
      state: 'an UnreachableName revert does not know the name',
      item: {
        success: false,
        returnData: encodeErrorResult({
          abi: parseAbi(['error UnreachableName(bytes name)']),
          errorName: 'UnreachableName',
          args: ['0x00'],
        }),
      },
      isSameResolver: true,
      result: { source: 'chain', record: null },
    },
    {
      state: 'a gateway 404 does not know the name',
      item: gatewayRejection(404),
      isSameResolver: true,
      result: { source: 'chain', record: null },
    },
    {
      state: 'a gateway 500 is a failed read',
      item: gatewayRejection(500),
      isSameResolver: true,
      result: { source: 'shown', record: shown },
    },
    {
      state: 'no read at all drops the record',
      item: undefined,
      isSameResolver: true,
      result: { source: 'chain', record: null },
    },
  ])('$state', ({ item, isSameResolver, result }) => {
    expect(
      selectRecordFromRead({ item, decode: decodeText, shown, isSameResolver }),
    ).toEqual(result)
  })
})

describe('selectReadRecords', () => {
  const RESOLVER: Address = '0x2222222222222222222222222222222222222222'
  const OTHER_RESOLVER: Address = '0x3333333333333333333333333333333333333333'
  const shownAddress = {
    coinType: 60,
    value: '0x1111111111111111111111111111111111111111',
  }
  const readText = { key: 'com.instagram', value: 'read_ig' }
  // The text read succeeds and the address read after it fails.
  const run = (shownResolver: Address) =>
    selectReadRecords({
      texts: ['com.instagram'],
      coins: [60],
      resolution: {
        resolverAddress: RESOLVER,
        resolvedData: [{ success: true, returnData: '0x01' as Hex }, failed],
      },
      shown: {
        texts: [{ key: 'com.instagram', value: 'shown_ig' }],
        coins: [shownAddress],
        resolverAddress: shownResolver,
      },
      decodeText: () => readText.value,
      decodeCoin: () => null,
    })

  it.each([
    {
      state: 'keeps the address the same resolver showed',
      resolver: RESOLVER,
      coins: [shownAddress],
    },
    {
      state: 'drops the address another resolver showed',
      resolver: OTHER_RESOLVER,
      coins: [],
    },
  ])('after a failed address read, $state', ({ resolver, coins }) => {
    expect(run(resolver)).toEqual({ texts: [readText], coins })
  })
})
