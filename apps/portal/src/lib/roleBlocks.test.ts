import { ok } from 'neverthrow'
import { expect, it, vi } from 'vitest'

const getLogs = vi.fn()
vi.mock('@/lib/wagmi/helpers', () => ({ safeGetClient: () => ok({ getLogs }) }))

it('looks up role changes by grantee across contracts and resources', async () => {
  const { readRoleBlocks } = await import('./roleBlocks')
  const address = '0x1111111111111111111111111111111111111111'
  getLogs.mockResolvedValue([{ blockNumber: 20n }, { blockNumber: 40n }])
  expect(await readRoleBlocks(address)).toMatchObject({ value: [20n, 40n] })
  expect(getLogs).toHaveBeenCalledWith(
    expect.objectContaining({ args: { account: address } }),
  )
})
