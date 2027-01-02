import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { decodeFunctionData, parseAbi, parseEther } from 'viem'
import { forkClients, seedFork } from './seed.ts'

const addresses = Array.from(
  { length: 6 },
  (_, i) => `0x${String(i + 1).padStart(40, '0')}`,
)

import { publicClient } from '../../helpers/anvil-client.ts'

const contracts = publicClient.chain.contracts
const hash = `0x${'a'.repeat(64)}`

async function localFork(t, overrides = {}) {
  const calls = []
  const results = {
    eth_chainId: '0xaa36a7',
    eth_getBlockByNumber: {
      number: '0x10',
      timestamp: '0x64',
      transactions: [],
    },
    eth_blockNumber: '0x50',
    eth_accounts: addresses,
    evm_setNextBlockTimestamp: null,
    anvil_mine: null,
    anvil_setCode: null,
    anvil_setBalance: null,
    eth_sendTransaction: hash,
    eth_call: `0x${10_000_000_000n.toString(16).padStart(64, '0')}`,
    eth_getTransactionReceipt: {
      status: '0x1',
      transactionHash: hash,
      blockNumber: '0x50',
      logs: [],
    },
  }
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const { id, method, params } = JSON.parse(body)
    calls.push({ method, params })
    res.setHeader('content-type', 'application/json')
    const reply = overrides[method] ?? { result: results[method] }
    res.end(JSON.stringify({ jsonrpc: '2.0', id, ...reply }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const seed = (accounts = 2) =>
    seedFork(
      { anvilPort: server.address().port, forkBlock: 16, chainId: 11155111 },
      accounts,
      new AbortController().signal,
    )
  const { testClient } = forkClients(
    server.address().port,
    new AbortController().signal,
  )
  return { seed, calls, request: (method) => testClient.request({ method }) }
}

test('Anvil setters can acknowledge with null while reads must produce a value', async (t) => {
  for (const method of [
    'evm_setNextBlockTimestamp',
    'anvil_mine',
    'anvil_setCode',
    'anvil_setBalance',
  ]) {
    const valid = await localFork(t)
    assert.equal(await valid.request(method), null)
    const missing = await localFork(t, { [method]: {} })
    await assert.rejects(missing.request(method), /missing result/)
  }
  const fork = await localFork(t, {
    eth_getBlockByNumber: { result: null },
    eth_blockNumber: { result: '0x1' },
  })
  await assert.rejects(
    fork.request('eth_getBlockByNumber'),
    /fork.*eth_getBlockByNumber.*null result/,
  )
  assert.equal(await fork.request('eth_blockNumber'), '0x1')
})

test('Anvil failures report only the stage, known method and normalized JSON-RPC code', async (t) => {
  for (const [code, display] of [
    [-32602, '-32602'],
    [12345678, 'unknown'],
    ['UNEXPECTED_VALUE', 'unknown'],
  ]) {
    const error = {
      code,
      message: 'UNEXPECTED_VALUE',
      data: 'UNEXPECTED_VALUE',
    }
    const { request, calls } = await localFork(t, {
      anvil_setBalance: { error, result: null },
    })
    await assert.rejects(request('anvil_setBalance'), {
      message: `Anvil wallet anvil_setBalance failed (RPC code ${display}).`,
    })
    assert.equal(calls.length, 1)
    await assert.rejects(request('UNEXPECTED_METHOD'), {
      message: 'Unknown Anvil method.',
    })
  }
})

test('prepares unlocked accounts and confirms both token mints on the session RPC', async (t) => {
  const { seed, calls } = await localFork(t)
  await seed()
  const params = (name) =>
    calls.filter((c) => c.method === name).map((c) => c.params)
  assert.deepEqual(params('anvil_mine'), [['0x40', '0x1']])
  assert.deepEqual(
    params('anvil_setCode'),
    addresses.slice(0, 2).map((address) => [address, '0x']),
  )
  assert.deepEqual(
    params('anvil_setBalance').map(([a, b]) => [a, BigInt(b)]),
    addresses.slice(0, 2).map((address) => [address, parseEther('10000')]),
  )
  const mints = params('eth_sendTransaction').map(([tx]) => {
    const { args } = decodeFunctionData({
      abi: parseAbi(['function mint(address,uint256)']),
      data: tx.data,
    })
    return [tx.from, tx.to, ...args]
  })
  assert.deepEqual(mints, [
    [addresses[0], contracts.usdc.address, addresses[0], 10_000_000_000n],
    [addresses[0], contracts.dai.address, addresses[0], parseEther('10000')],
  ])
  assert.equal(params('eth_getTransactionReceipt').length, 2)
})

test('Explorer only prepares the four accounts backing its browser wallet', async (t) => {
  const { seed, calls } = await localFork(t)
  await assert.rejects(seed(addresses.slice(1, 5)), /wallet/)
  assert.equal(
    calls.some((c) => c.method === 'anvil_mine'),
    false,
  )
  const expected = addresses.slice(0, 4)
  const result = await seed(expected)
  assert.deepEqual(result.accounts, expected)
  assert.equal(result.usdcBalance, 10_000_000_000n)
  assert.equal(calls.filter((c) => c.method === 'anvil_setBalance').length, 4)
})

test('refuses a different chain before changing state', async (t) => {
  const { seed, calls } = await localFork(t, { eth_chainId: { result: '0x1' } })
  await assert.rejects(seed, /Sepolia/)
  assert.equal(
    calls.some((c) => c.method === 'evm_setNextBlockTimestamp'),
    false,
  )
})

test('a reverted mint stops setup before the second mint', async (t) => {
  const { seed, calls } = await localFork(t, {
    eth_getTransactionReceipt: {
      result: { status: '0x0', blockNumber: '0x50', logs: [] },
    },
  })
  await assert.rejects(seed, /mint/)
  assert.equal(
    calls.filter((c) => c.method === 'eth_sendTransaction').length,
    1,
  )
})

test('a successful receipt with an unfunded wallet still fails setup', async (t) => {
  const { seed } = await localFork(t, {
    eth_call: { result: `0x${'0'.repeat(64)}` },
  })
  await assert.rejects(seed, /USDC funding/)
})
