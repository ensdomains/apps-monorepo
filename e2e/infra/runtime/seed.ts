import { setTimeout as delay } from 'node:timers/promises'
import {
  BaseError,
  erc20Abi,
  type HttpTransport,
  http,
  parseAbi,
  parseEther,
  parseUnits,
  RpcRequestError,
  TimeoutError,
} from 'viem'
import { createAnvilClients } from '../../helpers/anvil-client.ts'

const stages = new Map([
  ['anvil_nodeInfo', 'fork'],
  ['eth_getBlockByNumber', 'fork'],
  ['eth_chainId', 'chain'],
  ['eth_blockNumber', 'head'],
  ['eth_accounts', 'wallet'],
  ['evm_setNextBlockTimestamp', 'clock'],
  ['anvil_mine', 'mining'],
  ['anvil_setCode', 'wallet'],
  ['anvil_setBalance', 'wallet'],
  ['eth_sendTransaction', 'mint'],
  ['eth_getTransactionReceipt', 'receipt'],
  ['eth_call', 'balance'],
])

async function checked<T>(
  method: string,
  signal: AbortSignal,
  invoke: () => Promise<T>,
): Promise<T> {
  const stage = stages.get(method)
  if (!stage) throw new Error('Unknown Anvil method.')
  const failure = `Anvil ${stage} ${method} failed`
  const result = await invoke().catch((error) => {
    signal.throwIfAborted()
    // Anvil keeps mining on timeout. Check the head instead of submitting another mine.
    if (method === 'anvil_mine' && error instanceof TimeoutError) throw error
    const rpc =
      error instanceof BaseError
        ? error.walk((cause) => cause instanceof RpcRequestError)
        : undefined
    const code = rpc instanceof RpcRequestError ? rpc.code : undefined
    const isKnown =
      typeof code === 'number' &&
      Number.isInteger(code) &&
      code >= -32768 &&
      code <= -32000
    throw new Error(`${failure} (RPC code ${isKnown ? code : 'unknown'}).`)
  })
  if (result === undefined) throw new Error(`${failure} (missing result).`)
  // Anvil acknowledges setters with null. A pending receipt can also be null.
  if (
    result === null &&
    method.startsWith('eth_') &&
    method !== 'eth_getTransactionReceipt'
  )
    throw new Error(`${failure} (null result).`)

  return result
}

// Keep upstream error details out of logs. Only the stage and standard RPC codes are safe.
export function forkClients(port: number, signal: AbortSignal) {
  const url = `http://127.0.0.1:${port}`
  const transport: HttpTransport = (options) => {
    const client = http(url, {
      retryCount: 0,
      timeout: 60_000,
      fetchOptions: { redirect: 'error', signal },
    })(options)
    return {
      ...client,
      request: (request, options) =>
        checked(request.method, signal, () => client.request(request, options)),
    }
  }
  return createAnvilClients(url, transport)
}

export function fundedAccounts<T>(accounts: readonly T[], count: 2 | 4) {
  if (accounts.length < count)
    throw new Error(`Anvil needs ${count} unlocked test accounts.`)
  return accounts.slice(0, count)
}

const mintAbi = parseAbi(['function mint(address to, uint256 amount)'])

export async function seedFork(
  run: {
    readonly anvilPort: number
    readonly forkBlock: number
    readonly chainId: 11155111
  },
  wallet: 2 | 4 | readonly string[],
  signal: AbortSignal,
) {
  const { publicClient, testClient, walletClient } = forkClients(
    run.anvilPort,
    signal,
  )
  const block = await publicClient.getBlock()
  if (
    block.number !== BigInt(run.forkBlock) ||
    (await publicClient.getChainId()) !== run.chainId
  )
    throw new Error('The local chain does not match the Sepolia fork.')

  const contracts = publicClient.chain.contracts
  const accounts = fundedAccounts(
    await walletClient.getAddresses(),
    typeof wallet === 'number' ? wallet : 4,
  )
  if (
    typeof wallet !== 'number' &&
    (wallet.length !== accounts.length ||
      accounts.some(
        (address, index) =>
          address.toLowerCase() !== wallet[index].toLowerCase(),
      ))
  ) {
    throw new Error('The unlocked accounts do not match the browser wallet.')
  }
  const depth = 64
  const start = BigInt(Math.floor(Date.now() / 1000)) - BigInt(depth)
  await testClient.setNextBlockTimestamp({
    timestamp: (block.timestamp > start ? block.timestamp : start) + 1n,
  })
  await testClient.mine({ blocks: depth, interval: 1 }).catch((error) => {
    if (!(error instanceof TimeoutError)) throw error
  })
  const target = block.number + BigInt(depth)
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(600_000)])
  while ((await publicClient.getBlockNumber({ cacheTime: 0 })) < target) {
    await delay(2500, undefined, { signal: deadline })
  }

  for (const address of accounts) {
    await testClient.setCode({ address, bytecode: '0x' })
    await testClient.setBalance({ address, value: parseEther('10000') })
  }
  const account = accounts[0]
  for (const [token, decimals] of [
    [contracts.usdc, 6],
    [contracts.dai, 18],
  ] as const) {
    const hash = await walletClient.writeContract({
      account,
      address: token.address,
      abi: mintAbi,
      functionName: 'mint',
      args: [account, parseUnits('10000', decimals)],
    })
    const receipt = await publicClient.waitForTransactionReceipt({
      hash,
      timeout: 60_000,
      checkReplacement: false,
    })
    if (receipt.status !== 'success')
      throw new Error('Test token mint reverted.')
  }
  const usdcBalance = await publicClient.readContract({
    address: contracts.usdc.address,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [account],
  })
  if (usdcBalance < parseUnits('10000', 6))
    throw new Error('Test USDC funding was not reflected in the balance.')
  return { accounts, usdcBalance }
}
