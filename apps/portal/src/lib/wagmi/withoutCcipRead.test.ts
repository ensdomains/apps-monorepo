import { parseAbi, publicActions } from 'viem'
import { readContract } from 'viem/actions'
import { describe, expect, it } from 'vitest'
import {
  createEthCallClient,
  offchainLookupRevert,
  unreachableGateway,
} from '@/test-utils/ethCallClient'
import { withoutCcipRead } from './withoutCcipRead'

const TO = '0x1111111111111111111111111111111111111111'
const read = {
  address: TO,
  abi: parseAbi(['function answer() view returns (uint256)']),
  functionName: 'answer',
} as const

describe('withoutCcipRead', () => {
  it('sends no gateway request for an OffchainLookup when the input client is extended', async () => {
    const gateway = unreachableGateway()
    const extended = createEthCallClient(async () => {
      throw offchainLookupRevert(TO)
    }, gateway).extend(publicActions)

    await expect(
      readContract(withoutCcipRead(extended), read),
    ).rejects.toThrow()
    expect(gateway).not.toHaveBeenCalled()
  })

  it('still reads an honest answer through', async () => {
    const extended = createEthCallClient(
      async () => `0x${'2a'.padStart(64, '0')}`,
    ).extend(publicActions)

    await expect(readContract(withoutCcipRead(extended), read)).resolves.toBe(
      42n,
    )
  })
})
