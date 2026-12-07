import {
  encodeAbiParameters,
  encodeErrorResult,
  type Hex,
  parseAbi,
} from 'viem'
import { describe, expect, it } from 'vitest'
import { selectRecordFromRead } from './profileRecordRead'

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
