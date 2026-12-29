import {
  injectHeadlessWeb3Provider,
  Web3RequestKind,
} from '@ensdomains/headless-web3-provider'
import { bytesToHex } from 'viem'
import { mnemonicToAccount } from 'viem/accounts'
import { sepolia } from 'viem/chains'

// Public Anvil test accounts, in the same order as the browser fixtures.
export function forkWallet(rpcUrl: string, count: 2 | 4) {
  const accounts = Array.from({ length: count }, (_, addressIndex) =>
    mnemonicToAccount(
      'test test test test test test test test test test test junk',
      { addressIndex },
    ),
  )
  return {
    inject: injectHeadlessWeb3Provider,
    Web3RequestKind,
    addresses: accounts.map((account) => account.address),
    privateKeys: accounts.map((account) => {
      const { privateKey } = account.getHdKey()
      if (!privateKey) throw new Error('Missing Anvil test key')
      return bytesToHex(privateKey)
    }),
    chain: { ...sepolia, rpcUrls: { default: { http: [rpcUrl] } } },
  }
}
