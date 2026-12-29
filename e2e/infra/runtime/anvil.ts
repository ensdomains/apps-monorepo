const reads: Record<string, string> = {
  eth_getBlockByNumber: 'fork',
  eth_chainId: 'chain',
  eth_blockNumber: 'head',
  eth_accounts: 'wallet',
}
const setters: Record<string, string> = {
  evm_setNextBlockTimestamp: 'clock',
  anvil_mine: 'mining',
  anvil_setCode: 'wallet',
  anvil_setBalance: 'wallet',
}

export function fundedAccounts(accounts: string[], count: 2 | 4) {
  if (accounts.length < count)
    throw new Error(`Anvil needs ${count} unlocked test accounts.`)
  return accounts.slice(0, count)
}

export function anvilResult(
  method: string,
  reply: { error?: { code: number }; result?: unknown },
) {
  const setter = Object.hasOwn(setters, method)
  if (!setter && !Object.hasOwn(reads, method))
    throw new Error('Unknown Anvil method.')
  const failure = `Anvil ${setter ? setters[method] : reads[method]} ${method} failed`
  if (reply?.error != null) {
    const code = reply.error.code
    const known = Number.isInteger(code) && code >= -32768 && code <= -32000
    throw new Error(`${failure} (RPC code ${known ? code : 'unknown'}).`)
  }
  if (reply?.result === undefined)
    throw new Error(`${failure} (missing result).`)
  // Anvil 1.9 acknowledges these four setters with an explicit JSON null.
  if (!setter && reply.result === null)
    throw new Error(`${failure} (null result).`)
  return reply.result
}
