import {
  type CustomTransactionIntent,
  scopeTransactionId,
  transactionManager,
  useAtomicBatchSupport,
  useHasDeclinedAtomicUpgrade,
  waitForTransaction,
} from '@ens-apps/transaction-manager'
import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import { importDnsName } from '@ensdomains/ensjs/dns'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { type Address, encodeFunctionData, parseAbi, zeroAddress } from 'viem'
import {
  useConfig,
  useConnection,
  usePublicClient,
  useReadContract,
} from 'wagmi'
import { dnsRegistrarV2 } from '@/config'
import { getEnsOwnerQueryOptions } from '@/features/profile/hooks/useEnsOwner'
import { profileQueryKey } from '@/features/profile/hooks/useProfile'
import { createEOASigner } from '@/features/registry/utils/signer.helpers'
import {
  toEoaBatchIntent,
  toEoaCustomIntent,
} from '@/features/transaction-manager/helpers/intents'
import { useFlowAttempt } from '@/features/transaction-manager/hooks/useFlowAttempt'
import { useTransactionModal } from '@/features/transaction-manager/hooks/useTransactionModal'
import type { Transaction } from '@/features/transaction-manager/types'
import { getAppWalletClient } from '@/features/wallet/appWalletClient'
import { ensChain } from '@/lib/wagmi'
import { pollForIndexerSync } from '@/utils/query/pollForIndexerSync'
import { getDnsClaimErrorMessage } from '../helpers/dnsClaim'
import { keepResolver, type OldResolverChoice } from '../helpers/oldResolver'
import {
  type DnsClaimCall,
  DnsClaimCheckError,
  getDnsClaimQueryOptions,
} from '../queries/getDnsClaim'
import { getDnsImportDataQueryOptions } from '../queries/getDnsImportData'
import { getDnsOwnerQueryOptions } from '../queries/getDnsOwner'

const resolverApprovalAbi = parseAbi([
  'function isApprovedForAll(address account, address operator) view returns (bool)',
  'function setApprovalForAll(address operator, bool approved)',
])

const chainId = ensChain.id

const dnsRegistrarAddress = getChainContractAddress({
  chain: ensChain,
  contract: 'ensLegacyDnsRegistrar',
})

const publicResolverAddress = getChainContractAddress({
  chain: ensChain,
  contract: 'ensPublicResolver',
})

/**
 * How the onchain import claims the name:
 * - `claim` — the connected wallet is the DNS owner: `proveAndClaimWithResolver`
 *   (owner + public resolver + address record), preceded by a one-time
 *   PublicResolver operator approval for the DNSRegistrar when missing (the
 *   registrar calls `setAddr` on the user's behalf).
 * - `importWithoutOwnership` — the record points elsewhere: plain
 *   `proveAndClaim`, which assigns the name to the address in the record.
 *
 * With the v2 DNS registrar set, both modes send `claim`, which always gives
 * the name to the address in the record and needs no approval. Only `claim`
 * mode can use a custom resolver. If v1 has a different manager, a v1
 * `proveAndClaim` goes first, or `proveAndClaimWithResolver` (with the approval)
 * when the DNS owner chooses to replace that manager's resolver.
 */
export type DnsImportMode = 'claim' | 'importWithoutOwnership'

// See the claim step for why this is an upper bound.
const UNAPPROVED_CLAIM_GAS = 3_500_000n

type ImportSteps = {
  readonly shouldApprove: boolean
  readonly shouldBundle: boolean
  /** The v1 call that replaces an old manager before the v2 claim. */
  readonly managerSync: DnsClaimCall | null
  /** The v1 resolver that the DNS owner chose to keep. */
  readonly keptResolver: Address | null
}

/**
 * A declined account upgrade sent nothing from the bundle, so the import
 * continues as separate approve + claim steps.
 */
const withoutDeclinedBundle = (
  steps: ImportSteps,
  hasDeclinedUpgrade: boolean,
): ImportSteps =>
  hasDeclinedUpgrade ? { ...steps, shouldBundle: false } : steps

type UseDnsImportTransactionsParams = {
  readonly name: string
  /** The v2 DNS registrar. Null imports to v1 only. */
  readonly registrarV2: Address | null
  readonly mode: DnsImportMode
  /** A resolver to use in `claim` mode. ENSv2 only. */
  readonly customResolver: Address | null
  /** The DNS owner's answer when v1 has a resolver that is not ENS's own. */
  readonly oldResolverChoice?: OldResolverChoice | null
  /** The verify step gates this — only fetch proof/approval once verified. */
  readonly enabled: boolean
}

export const useDnsImportTransactions = ({
  name,
  registrarV2,
  mode,
  customResolver,
  oldResolverChoice = null,
  enabled,
}: UseDnsImportTransactionsParams) => {
  const config = useConfig()
  const publicClient = usePublicClient()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { address: connectedAddress } = useConnection()
  const { closeModal, clearTransaction } = useTransactionModal()
  const attempt = useFlowAttempt()

  // Idempotent per-step start guard — both the modal UI and the previous
  // step's auto-advance `onDone` route into the runners (transfer-flow pattern).
  const startedStepsRef = useRef<Set<string>>(new Set())

  const importDataQuery = useQuery({
    ...getDnsImportDataQueryOptions({ name }),
    enabled: enabled && !!connectedAddress && !registrarV2,
  })
  const claimQuery = useQuery({
    ...getDnsClaimQueryOptions({
      registrarAddress: registrarV2 ?? zeroAddress,
      name,
      from: connectedAddress ?? zeroAddress,
      customResolver: mode === 'claim' ? customResolver : null,
    }),
    enabled: enabled && !!connectedAddress && !!registrarV2,
  })
  const callQuery = registrarV2 ? claimQuery : importDataQuery

  const oldResolver = claimQuery.data?.oldResolver ?? null
  const isReplacing = !!oldResolver && oldResolverChoice === 'replace'
  // The v1 registrar writes the address record, so it needs the approval.
  const needsApproval = registrarV2 ? isReplacing : mode === 'claim'
  const approvalQuery = useReadContract({
    address: publicResolverAddress,
    abi: resolverApprovalAbi,
    functionName: 'isApprovedForAll',
    args: connectedAddress
      ? [connectedAddress as Address, dnsRegistrarAddress]
      : undefined,
    query: {
      enabled: enabled && needsApproval && !!connectedAddress,
    },
  })
  const isApprovalMissing = needsApproval && approvalQuery.data === false
  // Approve + claim go out as one EIP-5792 bundle when the wallet supports it.
  // The layout is fixed when the import starts: a refetch after the approval
  // or bundle lands must not swap the modal's rows mid-flow.
  const canBatchAtomically = useAtomicBatchSupport(chainId)
  const liveSteps: ImportSteps = {
    shouldApprove: isApprovalMissing,
    shouldBundle: isApprovalMissing && canBatchAtomically,
    managerSync:
      (isReplacing ? oldResolver?.replace : claimQuery.data?.managerSync) ??
      null,
    keptResolver:
      oldResolverChoice === 'keep' ? (oldResolver?.address ?? null) : null,
  }
  const [stepsAtStart, setStepsAtStart] = useState<ImportSteps | null>(null)
  const hasDeclinedUpgrade = useHasDeclinedAtomicUpgrade(chainId)
  const { shouldApprove, shouldBundle, managerSync } = withoutDeclinedBundle(
    stepsAtStart ?? liveSteps,
    hasDeclinedUpgrade,
  )

  const buildApproveIntent = (from: Address): CustomTransactionIntent =>
    toEoaCustomIntent({
      from,
      to: publicResolverAddress,
      data: encodeFunctionData({
        abi: resolverApprovalAbi,
        functionName: 'setApprovalForAll',
        args: [dnsRegistrarAddress, true],
      }),
      chainId,
    })

  const buildClaimIntent = (
    from: Address,
    call: DnsClaimCall,
  ): CustomTransactionIntent =>
    toEoaCustomIntent({ from, to: call.to, data: call.data, chainId })

  const claimCall: DnsClaimCall | undefined =
    claimQuery.data?.call ??
    (importDataQuery.data &&
      importDnsName.makeFunctionData(
        ensChain,
        mode === 'claim'
          ? {
              name,
              dnsImportData: importDataQuery.data,
              address: connectedAddress as Address,
            }
          : { name, dnsImportData: importDataQuery.data },
      ))

  const getRuntime = async () => {
    const walletClient = await getAppWalletClient(config, {
      account: connectedAddress,
    })
    if (!walletClient || !publicClient) throw new Error('No connected wallet')
    return {
      walletClient,
      signer: createEOASigner(walletClient),
    }
  }

  const finishFlow = () => {
    closeModal()
    clearTransaction()
    attempt.end()
    if (stepsAtStart?.keptResolver)
      keepResolver(name, stepsAtStart.keptResolver)
    void Promise.all([
      queryClient.invalidateQueries({
        queryKey: getEnsOwnerQueryOptions({ name }).queryKey,
      }),
      queryClient.invalidateQueries({
        queryKey: getDnsOwnerQueryOptions({ name, strict: true }).queryKey,
      }),
      queryClient.invalidateQueries({
        queryKey: getDnsOwnerQueryOptions({ name, strict: false }).queryKey,
      }),
      queryClient.invalidateQueries({ queryKey: ['dns-old-v1-resolver'] }),
    ])
    if (dnsRegistrarV2)
      void pollForIndexerSync({
        invalidateQueries: () =>
          queryClient.invalidateQueries({
            queryKey: profileQueryKey({ name }),
            refetchType: 'all',
          }),
      })
    void navigate({ to: '/$name', params: { name } })
  }

  const runStep = async (id: string, run: () => Promise<unknown>) => {
    if (startedStepsRef.current.has(id)) return
    startedStepsRef.current.add(id)
    try {
      await run()
    } catch (err) {
      // Tx reverts surface via the modal's machine state; non-tx failures
      // (e.g. wallet not connected) are logged. Clearing the guard allows retry.
      console.error(`DNS import step "${id}" failed:`, err)
      startedStepsRef.current.delete(id)
    }
  }

  const approveId = scopeTransactionId(
    `dns-import-approve-${name}`,
    attempt.scope,
  )
  const managerSyncId = scopeTransactionId(
    `dns-import-manager-sync-${name}`,
    attempt.scope,
  )
  const claimId = scopeTransactionId(`dns-import-claim-${name}`, attempt.scope)
  const bundleId = scopeTransactionId(
    `dns-import-bundle-${name}`,
    attempt.scope,
  )

  const runApprove = () =>
    runStep(approveId, async () => {
      const { walletClient, signer } = await getRuntime()
      const account = walletClient.account
      if (!account) throw new Error('Wallet client must have an account')
      const txId = transactionManager.startTransaction(
        buildApproveIntent(account.address),
        signer,
        {
          id: approveId,
          description: `Approve DNS registrar for ${name}`,
          publicClient,
          chainId,
        },
      )
      await waitForTransaction(txId)
    })

  const runManagerSync = () =>
    runStep(managerSyncId, async () => {
      if (!managerSync) throw new Error('DNS proof not ready')
      const { walletClient, signer } = await getRuntime()
      const account = walletClient.account
      if (!account) throw new Error('Wallet client must have an account')
      const txId = transactionManager.startTransaction(
        buildClaimIntent(account.address, managerSync),
        signer,
        {
          id: managerSyncId,
          description: `Sync manager for ${name}`,
          publicClient,
          chainId,
        },
      )
      await waitForTransaction(txId)
    })

  const runClaim = () =>
    runStep(claimId, async () => {
      if (!claimCall) throw new Error('DNS proof not ready')
      const { walletClient, signer } = await getRuntime()
      const account = walletClient.account
      if (!account) throw new Error('Wallet client must have an account')
      const txId = transactionManager.startTransaction(
        buildClaimIntent(account.address, claimCall),
        signer,
        {
          id: claimId,
          description: `Import ${name}`,
          publicClient,
          chainId,
        },
      )
      await waitForTransaction(txId)
    })

  const runBundle = () =>
    runStep(bundleId, async () => {
      if (!claimCall) throw new Error('DNS proof not ready')
      const { walletClient, signer } = await getRuntime()
      const account = walletClient.account
      if (!account) throw new Error('Wallet client must have an account')
      const txId = transactionManager.startTransaction(
        toEoaBatchIntent([
          buildApproveIntent(account.address),
          ...(managerSync
            ? [buildClaimIntent(account.address, managerSync)]
            : []),
          buildClaimIntent(account.address, claimCall),
        ]),
        signer,
        {
          id: bundleId,
          description: `Import ${name}`,
          publicClient,
          chainId,
        },
      )
      await waitForTransaction(txId)
    })

  const claimTransaction: Transaction = {
    id: claimId,
    title: mode === 'claim' ? 'Import name' : 'Import for DNS owner',
    transactionName: `Import ${name}`,
    intent: {
      prepare:
        claimCall && connectedAddress
          ? ({ walletClient }) => {
              return toEoaCustomIntent({
                from: walletClient.account.address,
                to: claimCall.to,
                data: claimCall.data,
                chainId,
                // Before the approval lands, a live estimate of the claim
                // reverts (the registrar can't setAddr yet) — fall back to a
                // cap so the modal shows an honest upper bound. Preview only:
                // `runClaim` submits without a cap, and by then the approval
                // has been mined so the wallet estimates it for real.
                //
                // Verifying the DNSSEC chain onchain dominates the cost — a
                // measured claim (6 RRSets, RSA + P-256) uses ~3.3M gas, so
                // anything near 600k understates it several-fold.
                ...(shouldApprove && !managerSync
                  ? { gas: UNAPPROVED_CLAIM_GAS }
                  : {}),
              })
            }
          : undefined,
      isPending: callQuery.isLoading,
      isError: callQuery.isError,
    },
    onStart: runClaim,
    onDone: finishFlow,
  }

  const bundleTransaction: Transaction = {
    id: bundleId,
    title: 'Import name',
    transactionName: `Approve DNS registrar and import ${name}`,
    intent: {
      prepare:
        claimCall && connectedAddress
          ? ({ walletClient }) =>
              toEoaBatchIntent([
                buildApproveIntent(walletClient.account.address),
                ...(managerSync
                  ? [
                      buildClaimIntent(
                        walletClient.account.address,
                        managerSync,
                      ),
                    ]
                  : []),
                buildClaimIntent(walletClient.account.address, claimCall),
              ])
          : undefined,
      isPending: callQuery.isLoading,
      isError: callQuery.isError,
    },
    onStart: runBundle,
    onDone: finishFlow,
  }

  const approveTransaction: Transaction = {
    id: approveId,
    title: 'Approve DNS registrar',
    transactionName: `Approve DNS registrar for ${name}`,
    intent: {
      prepare: ({ walletClient }) =>
        buildApproveIntent(walletClient.account.address),
    },
    onStart: runApprove,
    onDone: managerSync ? runManagerSync : runClaim,
  }
  const managerSyncTransaction: Transaction | null = managerSync && {
    id: managerSyncId,
    title: 'Sync manager',
    transactionName: `Sync manager for ${name}`,
    intent: {
      prepare: ({ walletClient }) =>
        toEoaCustomIntent({
          from: walletClient.account.address,
          ...managerSync,
          chainId,
          // Reverts until the approval lands, as for the claim.
          ...(shouldApprove ? { gas: UNAPPROVED_CLAIM_GAS } : {}),
        }),
    },
    onStart: runManagerSync,
    onDone: runClaim,
  }
  const sequentialTransactions = [
    ...(shouldApprove ? [approveTransaction] : []),
    ...(managerSyncTransaction ? [managerSyncTransaction] : []),
    claimTransaction,
  ]
  const transactions: Transaction[] = shouldBundle
    ? [bundleTransaction]
    : sequentialTransactions

  const startImport = () => {
    startedStepsRef.current = new Set()
    setStepsAtStart(liveSteps)
    if (connectedAddress) attempt.start(connectedAddress)
  }

  return {
    transactions,
    startImport,
    /** An attempt is in the modal. A banner shows its dialog only then. */
    isStarted: attempt.scope !== null,
    isReady:
      !!claimCall &&
      (!needsApproval || approvalQuery.data !== undefined) &&
      (!oldResolver || oldResolverChoice !== null),
    /** A v1 resolver that needs the DNS owner's answer before the import. */
    oldResolver: oldResolver?.address ?? null,
    /**
     * Fetching, building or pre-verifying the DNSSEC proof failed — for any
     * reason: a DNS or RPC error as much as an oracle rejection, which ensjs
     * doesn't tell apart. Word it neutrally; the debugger finds the cause.
     */
    isProofError:
      callQuery.isError && !(claimQuery.error instanceof DnsClaimCheckError),
    /** Why the v2 registrar refused the claim, in plain words. */
    claimError:
      claimQuery.error instanceof DnsClaimCheckError
        ? getDnsClaimErrorMessage(claimQuery.error.cause)
        : null,
  }
}
