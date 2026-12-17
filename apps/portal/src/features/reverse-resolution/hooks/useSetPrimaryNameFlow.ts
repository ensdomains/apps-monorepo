import { getRegistrarAddress } from '@ens-apps/l2-primary/v1'
import {
  type CustomTransactionIntent,
  scopeTransactionId,
  transactionManager,
  useAtomicBatchSupport,
  useHasDeclinedAtomicUpgrade,
  waitForTransaction,
} from '@ens-apps/transaction-manager'
import { ResultFn, TaggedError } from '@ens-apps/utils/neverthrow'
import { resultQueryOptions } from '@ens-apps/utils/tanstack-query/neverthrow'
import { createQueryKey } from '@ens-apps/utils/tanstack-query/queryKey'
import {
  type GetAddressRecordErrorType,
  getAddressRecord,
} from '@ensdomains/ensjs/public'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getWalletClient } from '@wagmi/core/actions'
import { fromPromise, ok } from 'neverthrow'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { match } from 'ts-pattern'
import { type Address, isAddress, type ReadContractErrorType } from 'viem'
import { useConfig, useConnection, usePublicClient } from 'wagmi'
import { envConfig } from '@/config'
import { useIsNameOwner } from '@/features/ownership/hooks/useIsNameOwner'
import { getPrimaryNameQueryOptions } from '@/features/profile/hooks/usePrimaryName'
import { getProfileQueryOptions } from '@/features/profile/hooks/useProfile'
import { useCanEditRecords } from '@/features/records/hooks/useCanEditRecords'
import { getNameResolverQueryOptions } from '@/features/records/hooks/useNameResolverAddress'
import { createEOASigner } from '@/features/registry/utils/signer.helpers'
import { toEoaBatchIntent } from '@/features/transaction-manager/helpers/intents'
import {
  isTransactionInFlight,
  useActiveTransactionState,
} from '@/features/transaction-manager/hooks/useActiveTransactionState'
import { useFlowAttempt } from '@/features/transaction-manager/hooks/useFlowAttempt'
import { useTransactionModal } from '@/features/transaction-manager/hooks/useTransactionModal'
import type { Transaction } from '@/features/transaction-manager/types'
import { ensChain } from '@/lib/wagmi'
import { safeGetClient } from '@/lib/wagmi/helpers'
import { getLegacyRegistryResolver } from '@/utils/ens/getLegacyRegistryResolver'
import { useReverseResolutionMutations } from '../components/ReverseResolutionTable/hooks/useReverseResolutionMutations'
import { useSwitchToRequiredNetwork } from '../components/ReverseResolutionTable/hooks/useSwitchToRequiredNetwork'
import { DEFAULT_REVERSE_REGISTRAR_ADDRESS } from '../config'
import { getNameReach } from '../helpers/getNameReach'
import { buildPrimaryNameIntent } from '../helpers/primaryNameIntents'
import {
  getPrimaryNamePlan,
  getResolverSetupReason,
  isPlannedSigner,
  type PrimaryNameCall,
  shouldBundlePrimaryNameCalls,
  shouldShowResolverSetup,
} from '../helpers/primaryNamePlan'
import { primaryNameForwardAddressKey } from '../primaryNameForwardAddressKey'
import { useResolverSetupCheck } from './useResolverSetupCheck'

const CHAIN_ID = ensChain.id
const ADDR_REVERSE_REGISTRAR = getRegistrarAddress(60, envConfig.network)

class EthAddressReadError extends TaggedError('EthAddressReadError')<{
  cause: GetAddressRecordErrorType
}> {}

class AddrReverseReadError extends TaggedError('AddrReverseReadError')<{
  cause: ReadContractErrorType
}> {}

/** The name's coin-60 record through the UniversalResolver; `null` when unset. */
const getEthAddressQueryOptions = (params: { readonly name: string }) =>
  resultQueryOptions({
    queryKey: primaryNameForwardAddressKey(params),
    queryFn: ResultFn(async function* () {
      const client = yield* safeGetClient()
      const record = yield* fromPromise(
        getAddressRecord(client, { name: params.name, coin: 60 }),
        (e) =>
          new EthAddressReadError({ cause: e as GetAddressRecordErrorType }),
      )
      const value = record?.value
      return ok(value && isAddress(value) ? value : null)
    }),
  })

const getHasAddrReverseQueryKey = createQueryKey<
  'get-has-addr-reverse',
  { readonly address: Address }
>('get-has-addr-reverse')

/** Whether `<address>.addr.reverse` has a resolver, which shadows `default.reverse`. */
const getHasAddrReverseQueryOptions = (params: { readonly address: Address }) =>
  resultQueryOptions({
    queryKey: getHasAddrReverseQueryKey(params),
    queryFn: ResultFn(async function* () {
      const client = yield* safeGetClient()
      const resolver = yield* fromPromise(
        getLegacyRegistryResolver(
          client,
          `${params.address.slice(2).toLowerCase()}.addr.reverse`,
        ),
        (e) => new AddrReverseReadError({ cause: e as ReadContractErrorType }),
      )
      return ok(resolver !== null)
    }),
  })

const CALL_COPY = {
  forward: { title: 'Set ETH address', action: 'Point the name at you' },
  'default-reverse': {
    title: 'Set default primary name',
    action: 'Set the default primary name',
  },
  'addr-reverse': {
    title: 'Set Ethereum primary name',
    action: 'Set the Ethereum primary name',
  },
} as const satisfies Record<PrimaryNameCall, { title: string; action: string }>

/** Sets `name` as the connected account's primary name. */
export const useSetPrimaryNameFlow = ({
  name,
  isExpired,
}: {
  readonly name: string
  readonly isExpired: boolean
}) => {
  const config = useConfig()
  const publicClient = usePublicClient()
  const queryClient = useQueryClient()
  const { address: account } = useConnection()
  const { isOpen, openModal, closeModal, clearTransaction } =
    useTransactionModal()
  const attempt = useFlowAttempt()
  const isInFlight = isTransactionInFlight(useActiveTransactionState())

  const primaryNameQuery = useQuery(getPrimaryNameQueryOptions(account))
  const ethAddressQuery = useQuery(getEthAddressQueryOptions({ name }))
  const hasAddrReverseQuery = useQuery({
    ...getHasAddrReverseQueryOptions({ address: account ?? '0x' }),
    enabled: !!account,
  })
  const resolverQuery = useQuery(getNameResolverQueryOptions({ name }))
  const owner = useIsNameOwner({ name })
  const addressAuthority = useCanEditRecords({
    name,
    roles: ['ROLE_SET_ADDRESS'],
    scope: { kind: 'address', coinType: 60n },
  })

  const recheck = useResolverSetupCheck({
    name,
    account,
    refetchAddress: ethAddressQuery.refetch,
    refetchPermissions: addressAuthority.refetchPermissions,
  })

  const plan = getPrimaryNamePlan({
    name,
    account,
    isExpired,
    primaryName: primaryNameQuery.isSuccess ? primaryNameQuery.data : undefined,
    forwardAddress: ethAddressQuery.isSuccess
      ? ethAddressQuery.data
      : undefined,
    isOwner: owner.isLoading ? undefined : owner.isOwner,
    canSetAddress:
      addressAuthority.isLoading || addressAuthority.isError
        ? undefined
        : addressAuthority.canEdit,
    reach: getNameReach(resolverQuery),
    hasAddrReverse: hasAddrReverseQuery.isSuccess
      ? hasAddrReverseQuery.data
      : undefined,
  })

  // Builds `setAddr` or `setAddress` to match the resolver, for the connected account only.
  const { getForwardResolutionRequest } = useReverseResolutionMutations({
    reverseRegistrarChainId: 60,
    coinType: 60,
    displayName: name,
  })
  const { isWrongChain, switchChainAsync, getSwitchToRequiredNetworkRequest } =
    useSwitchToRequiredNetwork({ reverseRegistrarChainId: 60 })

  const canBatchAtomically = useAtomicBatchSupport(CHAIN_ID)
  const hasDeclinedUpgrade = useHasDeclinedAtomicUpgrade(CHAIN_ID)
  // Fixed at start: reads refetch as writes land, and wallet support can settle
  // late; neither may reshape the modal mid-flow.
  const [layoutAtStart, setLayoutAtStart] = useState<{
    readonly calls: readonly PrimaryNameCall[]
    readonly shouldBundle: boolean
  } | null>(null)
  const calls = layoutAtStart?.calls ?? []
  // A declined upgrade sent nothing, so falling back to separate steps is safe.
  const shouldBundle = !!layoutAtStart?.shouldBundle && !hasDeclinedUpgrade

  const buildIntent = (
    call: PrimaryNameCall,
    from: Address,
  ): CustomTransactionIntent =>
    buildPrimaryNameIntent({
      call,
      name,
      from,
      chainId: CHAIN_ID,
      forwardRequest:
        call === 'forward' ? getForwardResolutionRequest(from) : null,
      defaultReverseRegistrar: DEFAULT_REVERSE_REGISTRAR_ADDRESS,
      addrReverseRegistrar: ADDR_REVERSE_REGISTRAR,
    })

  const idOf = (key: PrimaryNameCall | 'bundle') =>
    scopeTransactionId(`set-primary-name-${name}-${key}`, attempt.scope)

  // The modal's Start and the previous step's `onDone` both route here.
  const startedStepsRef = useRef<Set<string>>(new Set())
  const runStep = async (
    id: string,
    toIntent: (from: Address) => CustomTransactionIntent,
  ) => {
    if (startedStepsRef.current.has(id)) return
    startedStepsRef.current.add(id)
    try {
      const walletClient = await getWalletClient(config, { account })
      if (!walletClient.account || !publicClient)
        throw new Error('No connected wallet')
      if (!isPlannedSigner(attempt.scope, walletClient.account.address))
        throw new Error('The connected wallet changed since the flow started')
      const txId = transactionManager.startTransaction(
        toIntent(walletClient.account.address),
        createEOASigner(walletClient),
        {
          id,
          description: `Set ${name} as your primary name`,
          publicClient,
          chainId: CHAIN_ID,
        },
      )
      await waitForTransaction(txId)
    } catch (error) {
      // Reverts show in the modal; this surfaces failures before submission.
      console.error(`Set primary name step "${id}" failed:`, error)
      startedStepsRef.current.delete(id)
    }
  }

  const finish = () => {
    closeModal()
    clearTransaction()
    attempt.end()
    setLayoutAtStart(null)
    for (const queryKey of [
      ['get-primary-name'],
      ['get-reverse-resolution'],
      ['get-reverse-matches'],
      primaryNameForwardAddressKey({ name }),
      getProfileQueryOptions({ name }).queryKey,
      ...(account ? [getHasAddrReverseQueryKey({ address: account })] : []),
    ])
      void queryClient.invalidateQueries({ queryKey })
  }

  const bundleTransaction: Transaction = {
    id: idOf('bundle'),
    title: 'Set primary name',
    transactionName: `Set ${name} as your primary name`,
    steps: calls.map((call) => CALL_COPY[call].action),
    intent: {
      prepare: ({ walletClient }) =>
        toEoaBatchIntent(
          calls.map((call) => buildIntent(call, walletClient.account.address)),
        ),
    },
    onStart: () =>
      void runStep(idOf('bundle'), (from) =>
        toEoaBatchIntent(calls.map((call) => buildIntent(call, from))),
      ),
    onDone: finish,
  }

  const runCall = (call: PrimaryNameCall) =>
    runStep(idOf(call), (from) => buildIntent(call, from))

  const sequentialTransactions: Transaction[] = calls.map((call, index) => {
    const next = calls[index + 1]
    return {
      id: idOf(call),
      title: CALL_COPY[call].title,
      transactionName: `${CALL_COPY[call].action} for ${name}`,
      intent: {
        prepare: ({ walletClient }) =>
          buildIntent(call, walletClient.account.address),
      },
      onStart: () => void runCall(call),
      onDone: next ? () => void runCall(next) : finish,
    }
  })

  // A closed attempt with nothing in flight, including one whose write settled
  // after closing, drops its steps so the next flow's modal doesn't show them.
  const { scope, end: endAttempt } = attempt
  useEffect(() => {
    if (scope && !isOpen && !isInFlight) {
      endAttempt()
      setLayoutAtStart(null)
    }
  }, [scope, isOpen, isInFlight, endAttempt])

  // A wallet switch can unmount the selection toolbar before its account effect runs.
  useEffect(() => (scope ? closeModal : undefined), [scope, closeModal])

  // Another wallet needs its own plan, so a wallet switch closes this attempt.
  useEffect(() => {
    if (scope && !isPlannedSigner(scope, account)) closeModal()
  }, [scope, account, closeModal])

  const start = async () => {
    if (attempt.scope && isInFlight) {
      openModal()
      return
    }
    if (plan.kind !== 'ready' || !account) return
    if (isWrongChain) {
      try {
        await switchChainAsync(getSwitchToRequiredNetworkRequest())
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : 'Failed to switch network',
        )
        return
      }
    }
    startedStepsRef.current = new Set()
    setLayoutAtStart({
      calls: plan.calls,
      shouldBundle: shouldBundlePrimaryNameCalls({
        calls: plan.calls,
        canBatchAtomically,
        hasDeclinedUpgrade,
      }),
    })
    attempt.start(account)
  }

  const shouldShowSetup = shouldShowResolverSetup(
    plan,
    isInFlight,
    scope,
    recheck.status,
  )
  return {
    shouldShowResolverSetup: shouldShowSetup,
    setupReason: getResolverSetupReason(addressAuthority.resolverAddress),
    checkAgain: recheck.mutate,
    isChecking: recheck.isPending,
    hasCheckError: recheck.isError,
    isOffered:
      plan.kind === 'ready' &&
      shouldShowSetup === false &&
      (isInFlight === false || scope !== null),
    start,
    // Empty while idle: the page's other flows share the one modal.
    transactions: match({ isActive: !!attempt.scope, shouldBundle })
      .with({ isActive: false }, () => [])
      .with({ shouldBundle: true }, () => [bundleTransaction])
      .otherwise(() => sequentialTransactions),
  }
}
