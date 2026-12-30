import {
  type BuildHcaDeploymentCallParams,
  buildHcaDeploymentCall,
  buildHcaOwnerExecutionCall,
  type Call,
  verifyStandaloneHca,
} from '@ens-apps/smart-account'
import { TaggedError } from '@ens-apps/utils/neverthrow'
import { sendTransaction, waitForTransactionReceipt } from '@wagmi/core'
import {
  type Address,
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  type PublicClient,
} from 'viem'
import type { Config as WagmiConfig } from 'wagmi'
import { chain } from '@/config'
import { TOKENS } from '@/lib/tokens'
import { ensureWalletChain } from '@/lib/wallet/ensureWalletChain'
import {
  type WalletRequestListener,
  whileWalletAsks,
} from '@/lib/wallet/walletSignaturePrompt'

/** The account only ever holds USDC: every intent is funded and paid in it. */
const LEFTOVER_TOKENS = [TOKENS.USDC]

/** A registration still needs the funds, so nothing was sent. */
export class FundsHeldForRegistrationError extends TaggedError(
  'FundsHeldForRegistrationError',
)<{
  readonly registrationName: string
}> {}

/** The withdrawal could not be sent, or a transaction it sent reverted. */
export class LeftoverFundsWithdrawalError extends TaggedError(
  'LeftoverFundsWithdrawalError',
)<{
  readonly cause?: unknown
}> {}

export type LeftoverFund = {
  readonly token: Address
  readonly symbol: string
  readonly decimals: number
  readonly amount: bigint
}

export type LeftoverFunds = {
  /** False while the account has no code: withdrawing deploys it first. */
  readonly isDeployed: boolean
  /** Non-zero balances only. */
  readonly funds: readonly LeftoverFund[]
}

export const formatLeftoverFunds = (funds: readonly LeftoverFund[]): string =>
  funds
    .map(
      ({ amount, decimals, symbol }) =>
        `${formatUnits(amount, decimals)} ${symbol}`,
    )
    .join(', ')

/**
 * What the smart account holds after its payments. Registration funds it for
 * the highest quoted cost and spends only the actual one, so the rest stays.
 * A failed read rejects rather than dropping the token: a withdrawal built on
 * a partial read would leave that balance behind.
 */
export const readLeftoverFunds = async (
  publicClient: PublicClient,
  hca: Address,
): Promise<LeftoverFunds> => {
  const [code, amounts] = await Promise.all([
    publicClient.getCode({ address: hca }),
    Promise.all(
      LEFTOVER_TOKENS.map(({ address }) =>
        publicClient.readContract({
          address,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [hca],
        }),
      ),
    ),
  ])
  return {
    isDeployed: Boolean(code && code !== '0x'),
    funds: LEFTOVER_TOKENS.flatMap(({ address, symbol, decimals }, index) => {
      const amount = amounts[index] ?? 0n
      return amount > 0n ? [{ token: address, symbol, decimals, amount }] : []
    }),
  }
}

const send = async (
  wagmiConfig: WagmiConfig,
  owner: Address,
  call: Call,
  onWalletRequestChange: WalletRequestListener | undefined,
): Promise<void> => {
  const hash = await whileWalletAsks(onWalletRequestChange, () =>
    sendTransaction(wagmiConfig, {
      account: owner,
      chainId: chain.id,
      to: call.to,
      data: call.data,
      value: call.value,
    }),
  )
  const receipt = await waitForTransactionReceipt(wagmiConfig, {
    hash,
    chainId: chain.id,
  })
  if (receipt.status !== 'success') {
    throw new LeftoverFundsWithdrawalError({
      message: `Transaction ${hash} reverted`,
      cause: receipt,
    })
  }
}

export type WithdrawLeftoverFundsResult = {
  readonly withdrawn: readonly LeftoverFund[]
}

/**
 * Send every leftover balance back to the owner in one `executeByOwner`, a
 * direct owner transaction that costs gas. A session can't do this: its
 * validator only allows registration-shaped calls. An undeployed account
 * (funded by a bridge that landed before its first registration) is deployed
 * first, in a transaction of its own.
 */
export const withdrawLeftoverFunds = async (params: {
  readonly hca: Address
  readonly owner: Address
  readonly hcaClient: BuildHcaDeploymentCallParams['client'] | null
  readonly publicClient: PublicClient
  readonly wagmiConfig: WagmiConfig
  /** Rebuilds the account client, which still believes it is counterfactual. */
  readonly refreshAccount: () => Promise<void>
  /** The name of a registration that still needs the funds, if any. */
  readonly findPendingRegistration: () => Promise<string | null>
  /** True only while the wallet holds one of the transactions. */
  readonly onWalletRequestChange?: WalletRequestListener
}): Promise<WithdrawLeftoverFundsResult> => {
  const { hca, owner, hcaClient, publicClient, wagmiConfig } = params
  await ensureWalletChain(wagmiConfig, chain.id)

  // Read now, not from the cached query: transferring more than the balance
  // reverts, and less leaves dust behind.
  const { isDeployed, funds } = await readLeftoverFunds(publicClient, hca)
  if (funds.length === 0) return { withdrawn: [] }

  // Checked here too, not only in the dialog: a registration can start after
  // the balance was shown.
  const registrationName = await params.findPendingRegistration()
  if (registrationName) {
    throw new FundsHeldForRegistrationError({
      message: `The registration of ${registrationName} still needs these funds`,
      registrationName,
    })
  }

  if (!isDeployed) {
    if (!hcaClient) {
      throw new LeftoverFundsWithdrawalError({
        message: 'Smart account client is not ready',
      })
    }
    await send(
      wagmiConfig,
      owner,
      buildHcaDeploymentCall({
        client: hcaClient,
        chainId: chain.id,
        expectedHca: hca,
        expectedOwner: owner,
      }),
      params.onWalletRequestChange,
    )
    // Right away, not after the withdrawal: a declined withdrawal must not
    // leave a counterfactual client that re-deploys inside the next intent.
    await params.refreshAccount()
  }
  // `executeByOwner` is `onlyOwner`; fail readably before the wallet opens.
  await verifyStandaloneHca({
    publicClient,
    hca,
    expectedOwner: owner,
    chainId: chain.id,
  })

  await send(
    wagmiConfig,
    owner,
    buildHcaOwnerExecutionCall({
      hca,
      calls: funds.map(({ token, amount }) => ({
        to: token,
        value: 0n,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: 'transfer',
          args: [owner, amount],
        }),
      })),
    }),
    params.onWalletRequestChange,
  )
  return { withdrawn: funds }
}
