import {
  connect,
  createConfig,
  getConnection,
  http,
  type MockParameters,
  mock,
} from '@wagmi/core'
import { SwitchChainError, UserRejectedRequestError } from 'viem'
import { base, mainnet, sepolia } from 'viem/chains'
import { describe, expect, it, vi } from 'vitest'
import { ensureWalletChain, WalletChainError } from './ensureWalletChain'

const ACCOUNT = '0x1111111111111111111111111111111111111111'

const setup = async ({
  connectOn,
  features,
}: {
  readonly connectOn?: typeof mainnet.id | typeof base.id
  readonly features?: MockParameters['features']
} = {}) => {
  const config = createConfig({
    chains: [mainnet, base],
    connectors: [mock({ accounts: [ACCOUNT], features })],
    syncConnectedChain: false,
    transports: { [mainnet.id]: http(), [base.id]: http() },
  })
  const [connector] = config.connectors
  if (!connector) throw new Error('No mock connector')
  if (connectOn) await connect(config, { connector, chainId: connectOn })
  return { config, connector }
}

describe('ensureWalletChain', () => {
  it('moves a wallet on another chain', async () => {
    const { config } = await setup({ connectOn: base.id })
    await ensureWalletChain(config, mainnet.id)
    expect(getConnection(config).chainId).toBe(mainnet.id)
  })

  it('shares one switch between concurrent calls', async () => {
    const { config, connector } = await setup({ connectOn: base.id })
    const switchChain = vi.spyOn(connector, 'switchChain')
    await Promise.all([
      ensureWalletChain(config, mainnet.id),
      ensureWalletChain(config, mainnet.id),
    ])
    expect(switchChain).toHaveBeenCalledTimes(1)
  })

  it("rethrows the wallet's rejection of the switch", async () => {
    const { config } = await setup({
      connectOn: mainnet.id,
      features: { switchChainError: true },
    })
    await expect(ensureWalletChain(config, base.id)).rejects.toBeInstanceOf(
      UserRejectedRequestError,
    )
  })

  it('asks for a chain the wallet has turned off to be turned on', async () => {
    const { config, connector } = await setup({ connectOn: base.id })
    vi.spyOn(connector, 'switchChain').mockRejectedValueOnce(
      new SwitchChainError(
        Object.assign(new Error('unknown chain: 0x1'), { code: 4901 }),
      ),
    )
    await expect(ensureWalletChain(config, mainnet.id)).rejects.toThrow(
      'Turn on Ethereum in your wallet, then try again.',
    )
  })

  it('refuses without a connection and leaves the app chain alone', async () => {
    const { config } = await setup()
    await expect(ensureWalletChain(config, base.id)).rejects.toBeInstanceOf(
      WalletChainError,
    )
    expect(config.state.chainId).toBe(mainnet.id)
  })

  it('leaves chains outside the config to the wallet', async () => {
    const { config } = await setup({ connectOn: base.id })
    await ensureWalletChain(config, sepolia.id)
    expect(getConnection(config).chainId).toBe(base.id)
  })
})
