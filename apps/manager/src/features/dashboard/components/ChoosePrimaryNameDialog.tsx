import {
  HcaFundingDeclinedError,
  transactionManager,
} from '@ens-apps/transaction-manager'
import { $qk } from '@ens-apps/utils/tanstack-query/queryKey'
import { Trans, useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSelector } from '@xstate/react'
import { Check, CircleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { match } from 'ts-pattern'
import type { Address, PublicClient } from 'viem'
import { getAddress } from 'viem'
import { type Connector, useChainId, useConnection } from 'wagmi'
import * as ImageFallback from '@/components/atoms/ImageFallback'
import { PatternAvatar } from '@/components/atoms/PatternAvatar/PatternAvatar'
import { HcaFundingConfirmDialog } from '@/components/HcaFundingConfirmDialog'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { ResolverSetupConfirmDialog } from '@/features/profile/components/dialogs/ResolverSetupConfirmDialog'
import { useSetPrimaryName } from '@/features/profile/hooks/useSetPrimaryName'
import {
  getPrimaryNamePreparation,
  hasV1RegistryResolver,
  type PrimaryNamePreparation,
} from '@/features/profile/service/primaryNamePreparation'
import { profileAvatarRecordsQuery } from '@/features/profile/service/profileAvatarRecords'
import { imageRecordQuery } from '@/features/profile/service/profileImageRecord'
import { profileRecordsQuery } from '@/features/profile/service/profileRecords'
import { saveRecords } from '@/features/profile/service/profileRecordTransactions'
import { profileReverseNameQuery } from '@/features/profile/service/profileReverseName'
import { resolverWriteAccessQuery } from '@/features/profile/service/resolverWriteAccess'
import {
  OwnedResolverNotReadyError,
  ResolverChangeNotAuthorizedError,
  setupControlledResolver,
} from '@/features/profile/service/setupControlledResolver'
import {
  type SmartAccountContextValue,
  useSmartAccountContext,
} from '@/lib/smart-account'
import { cn } from '@/lib/utils'
import { publicClient } from '@/lib/wagmi'
import { hasOwnerWallet } from '@/lib/wallet'
import { useIsWalletPromptOpen } from '@/lib/wallet/walletPrompt'
import { isAwaitingWalletSignature } from '@/lib/wallet/walletSignaturePrompt'
import { usePrimaryNameDomains } from '../hooks/usePrimaryNameDomains'
import type { PrimaryNameDomain } from '../service/queries/getPrimaryNameDomains'
import { resolveDomainLabel } from '../utils'
import {
  type ConfirmButtonStage,
  getConfirmButtonStage,
  getResolverSetupReplacement,
  isConfirmationForSelection,
  isConfirmBlocked,
  needsPrimaryNameConfirmation,
  PRIMARY_NAME_PAGE_SIZE,
  type PrimaryNameConfirmation,
} from './ChoosePrimaryNameDialog.handlers'
import {
  PrimaryNameListFooter,
  PrimaryNameSearch,
} from './PrimaryNameListControls'

interface ChoosePrimaryNameDialogProps {
  readonly onUpdated?: () => void
  readonly children?: React.ReactNode
  readonly open?: boolean
  readonly onOpenChange?: (open: boolean) => void
  readonly onCloseAutoFocus?: React.ComponentProps<
    typeof DialogContent
  >['onCloseAutoFocus']
}

const getPrimaryNameErrorMessage = (
  error: Error | null,
  fallback: string,
): string | undefined =>
  error && !(error instanceof HcaFundingDeclinedError)
    ? error.message || fallback
    : undefined

const getSetupResolverErrorMessage = (
  error: Error | null,
  messages: {
    readonly notAuthorized: string
    readonly notReady: string
  },
): string | undefined => {
  if (error instanceof ResolverChangeNotAuthorizedError) {
    return messages.notAuthorized
  }
  if (error instanceof OwnedResolverNotReadyError) {
    return messages.notReady
  }
  return error?.message
}

const PrimaryNameSkeletonList = () => (
  <div className="flex flex-col gap-2">
    {Array.from(
      { length: PRIMARY_NAME_PAGE_SIZE },
      (_, i) => `skeleton-${i}`,
    ).map((skeletonId) => (
      <div className="flex items-center gap-3 rounded-sm p-3" key={skeletonId}>
        <div className="size-8.5 shrink-0 animate-pulse rounded-sm bg-gray-200" />
        <div className="h-5 w-37.5 animate-pulse rounded bg-gray-200" />
      </div>
    ))}
  </div>
)

const PrimaryNameOptionAvatar = ({
  label,
  avatarRecord,
}: {
  readonly label: string
  readonly avatarRecord?: string
}) => {
  const { t } = useLingui()
  const { data: avatarUrl } = useQuery(imageRecordQuery(avatarRecord))

  return (
    <ImageFallback.Root className="contents">
      <ImageFallback.Image
        alt={t`${label} avatar`}
        className="size-full object-cover"
        src={avatarUrl ?? undefined}
      />
      <ImageFallback.Fallback>
        <PatternAvatar
          className="size-full rounded-sm border-none bg-transparent p-0 shadow-none"
          name={label}
        />
      </ImageFallback.Fallback>
    </ImageFallback.Root>
  )
}

const PrimaryNameOption = ({
  domain,
  selectedName,
  isSubmitting,
  isUnreachable,
  onSelectName,
}: {
  readonly domain: PrimaryNameDomain
  readonly selectedName: string | null
  readonly isSubmitting: boolean
  readonly isUnreachable: boolean
  readonly onSelectName: (name: string) => void
}) => {
  const { t } = useLingui()
  const label = resolveDomainLabel(domain)
  const isSelected = selectedName === label
  const { data: avatarRecords } = useQuery(profileAvatarRecordsQuery(label))
  const avatarRecord = avatarRecords?.texts
    .find((record) => record.key === 'avatar')
    ?.value.trim()

  return (
    <button
      aria-label={t`Select ${label} as primary name`}
      aria-pressed={isSelected}
      className={`flex items-center justify-between gap-3 rounded-sm border p-3 transition-colors ${
        isSelected
          ? 'border-ens-blue bg-ens-lapis-dust'
          : 'border-ens-gray-two hover:border-ens-blue/50 hover:bg-ens-white'
      } ${isSubmitting || isUnreachable ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
      disabled={isSubmitting || isUnreachable}
      key={domain.id}
      onClick={() => onSelectName(label)}
      type="button"
    >
      <div className="flex items-center gap-3">
        <div className="relative size-8.5 shrink-0 overflow-hidden rounded-sm bg-ens-white">
          <PrimaryNameOptionAvatar avatarRecord={avatarRecord} label={label} />
        </div>
        <div className="flex flex-col items-start gap-1 text-left">
          <span className="font-mono text-[16px] text-foreground leading-[0.96] tracking-[-0.32px]">
            {label}
          </span>
          {isUnreachable && (
            <span className="font-sans text-muted-foreground text-xs">
              <Trans>
                No longer resolves, usually because its parent name expired or
                was upgraded without it
              </Trans>
            </span>
          )}
        </div>
      </div>
      {isSelected && (
        <Check className="size-5 shrink-0 text-ens-blue" strokeWidth={2.5} />
      )}
    </button>
  )
}

/** Label for the confirm button, reflecting the current step of the flow. */
const ConfirmButtonLabel = ({
  stage,
}: {
  readonly stage: ConfirmButtonStage
}) => {
  const { t } = useLingui()

  return match(stage)
    .with('awaiting-wallet', () => (
      <>{t`Switch over to your wallet to confirm`}</>
    ))
    .with('setting-up-resolver', () => <>{t`Updating profile...`}</>)
    .with('setting-eth-address', () => <>{t`Updating address...`}</>)
    .with('submitting', () => <>{t`Setting...`}</>)
    .with('idle', () => <>{t`Set as Primary`}</>)
    .exhaustive()
}

/** Renders a plain error message for any failure in the set-primary flow. */
const PrimaryNameErrorNotice = ({
  errorMessage,
}: {
  readonly errorMessage: string | undefined
}) => {
  if (!errorMessage) return null

  return (
    <Alert variant="destructive">
      <AlertDescription>{errorMessage}</AlertDescription>
    </Alert>
  )
}

const MissingResolvingNamesNotice = ({
  hasFailed,
  isLoading,
}: {
  readonly hasFailed: boolean
  readonly isLoading: boolean
}) =>
  hasFailed && !isLoading ? (
    <p className="font-sans text-muted-foreground text-sm">
      <Trans>
        Names that point to your wallet couldn’t be loaded, so some may be
        missing.
      </Trans>
    </p>
  ) : null

const EthAddressUpdateNotice = ({
  id,
  ownerAddress,
  existingEthAddress,
}: {
  readonly id?: string
  readonly ownerAddress: Address | null
  readonly existingEthAddress: Address | null
}) => {
  const { t } = useLingui()
  if (!ownerAddress) return null
  return (
    <Alert icon={<CircleAlert className="size-4" />} id={id} variant="warning">
      <AlertDescription>
        <p>
          {existingEthAddress
            ? t`This name points to a different wallet. If you continue, we’ll update it to your current wallet and set this name as your primary.`
            : t`This name doesn’t have a wallet address yet. If you continue, we’ll set it to your current wallet and make this name your primary.`}
        </p>
        <div className="mt-2 w-full rounded-md bg-amber-100/60 px-2.5 py-1.5">
          <p className="break-all font-mono text-amber-900 text-xs">
            {ownerAddress}
          </p>
        </div>
      </AlertDescription>
    </Alert>
  )
}

const EthAddressConfirmDialog = ({
  confirmation,
  onConfirm,
  onOpenChange,
}: {
  readonly confirmation: PrimaryNameConfirmation | null
  readonly onConfirm: () => void
  readonly onOpenChange: (open: boolean) => void
}) => (
  <AlertDialog
    onOpenChange={onOpenChange}
    open={confirmation?.kind === 'update-eth-address'}
  >
    <AlertDialogContent aria-describedby="primary-name-eth-address-warning">
      <AlertDialogHeader>
        <AlertDialogTitle>
          <Trans>Set this as your primary name?</Trans>
        </AlertDialogTitle>
      </AlertDialogHeader>
      <EthAddressUpdateNotice
        existingEthAddress={confirmation?.existingEthAddress ?? null}
        id="primary-name-eth-address-warning"
        ownerAddress={confirmation?.ownerAddress ?? null}
      />
      <AlertDialogFooter className="flex-row md:ml-auto md:w-2/3">
        <Button
          className="flex-1/3 uppercase"
          onClick={() => onOpenChange(false)}
          size="lg"
          variant="outline"
        >
          <Trans>Cancel</Trans>
        </Button>
        <Button
          className="flex-2/3 uppercase"
          onClick={() => {
            onConfirm()
            onOpenChange(false)
          }}
          size="lg"
        >
          <Trans>Confirm</Trans>
        </Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
)

const useUpdateEthAddressMutation = ({
  account,
  chainId,
  connector,
  selectedName,
  onTxId,
}: {
  readonly account: SmartAccountContextValue
  readonly chainId: number
  readonly connector: Connector | undefined
  readonly selectedName: string | null
  readonly onTxId: (txId: string) => void
}) =>
  useMutation({
    mutationFn: async ({
      resolverAddress,
      existingEthAddress,
    }: Extract<PrimaryNamePreparation, { kind: 'update-eth-address' }>) => {
      if (!selectedName || !account.ownerAddress) return

      const walletAddress = account.ownerAddress as Address

      // Writing a record on an existing resolver is an owner-EOA transaction,
      // not an HCA intent — the resolver authorizes the owner wallet, and the
      // session validator's action policy rejects the same call as an intent.
      // Require the wallet still bound to the owner: `resolverWriteAccess`
      // probed from that address, so a mid-switch wallet would revert on-chain.
      const { walletClient } = account
      if (!hasOwnerWallet(walletClient, walletAddress)) {
        return
      }

      // The probed resolver, not the one resolution passed through (a URv1 reports the read-only ENSV2Resolver).
      await saveRecords({
        name: selectedName,
        before: {
          texts: [],
          coins: existingEthAddress
            ? [{ coinType: 60, value: existingEthAddress }]
            : [],
        },
        after: {
          texts: [],
          coins: [{ coinType: 60, value: getAddress(walletAddress) }],
        },
        signer: { type: 'eoa', walletClient, connector },
        accountAddress: walletClient.account.address,
        publicClient: publicClient as PublicClient,
        chainId,
        resolverAddress,
        onTxId,
      })
    },
    onError: (error) => {
      console.error('Failed to set ETH address record:', error)
    },
  })

/**
 * Set up a resolver this wallet can write to, then seed the ETH address.
 * Owner-EOA transactions; runs before set-primary when write access is missing.
 */
const useSetupResolverMutation = ({
  account,
  chainId,
  connector,
  selectedName,
  onTxId,
}: {
  readonly account: SmartAccountContextValue
  readonly chainId: number
  readonly connector: Connector | undefined
  readonly selectedName: string | null
  readonly onTxId: (txId: string) => void
}) => {
  const { t } = useLingui()

  return useMutation({
    mutationFn: async () => {
      if (!selectedName || !account.ownerAddress) return

      const { walletClient } = account
      if (!hasOwnerWallet(walletClient, account.ownerAddress)) {
        throw new Error(t`Please finish connecting your wallet, then try again`)
      }

      await setupControlledResolver({
        name: selectedName,
        signer: { type: 'eoa', walletClient, connector },
        ownerAddress: account.ownerAddress,
        publicClient: publicClient as PublicClient,
        chainId,
        before: { texts: [], coins: [] },
        after: {
          texts: [],
          coins: [{ coinType: 60, value: getAddress(account.ownerAddress) }],
        },
        onTxId,
      })
    },
    onError: (error) => {
      console.error('Failed to set up resolver for primary name:', error)
    },
  })
}

export const ChoosePrimaryNameDialog = ({
  onUpdated,
  children,
  open: controlledOpen,
  onOpenChange,
  onCloseAutoFocus,
}: ChoosePrimaryNameDialogProps) => {
  const { t } = useLingui()
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen
  const setOpen = (nextOpen: boolean) => {
    setInternalOpen(nextOpen)
    onOpenChange?.(nextOpen)
  }
  const [selectedName, setSelectedName] = useState<string | null>(null)
  const [confirmation, setConfirmation] =
    useState<PrimaryNameConfirmation | null>(null)
  const [isCheckingPreparation, setIsCheckingPreparation] = useState(false)
  const [preparationError, setPreparationError] = useState<Error | null>(null)
  const { address, connector } = useConnection()
  const account = useSmartAccountContext()
  const queryClient = useQueryClient()
  const chainId = useChainId()

  const {
    submit: submitPrimaryName,
    isSubmitting,
    isAwaitingWallet,
    error: primaryNameError,
    fundingPrompt,
    approveFunding,
    declineFunding,
  } = useSetPrimaryName({
    onSuccess: () => {
      toast.success(t`Primary name set successfully`)
      queryClient.invalidateQueries({
        queryKey: $qk({ $scope: 'profile', $action: 'reverse_name' }),
      })
      queryClient.invalidateQueries({
        queryKey: $qk({ $scope: 'profile', $action: 'resolver_write_access' }),
      })
      queryClient.invalidateQueries({
        queryKey: $qk({ $scope: 'profile', $action: 'get_records' }),
      })
      setConfirmation(null)
      setOpen(false)
      onUpdated?.()
    },
  })

  // Declining the funding prompt is a user cancellation, not an error.
  const primaryNameErrorMessage = getPrimaryNameErrorMessage(
    primaryNameError,
    t`Failed to set primary name`,
  )

  // Fetch current primary name from reverse resolver
  const { data: reverseName } = useQuery({
    ...profileReverseNameQuery(account.ownerAddress ?? undefined),
    enabled: open && !!account.ownerAddress,
  })

  const nameList = usePrimaryNameDomains({
    address,
    ownerAddress: account.ownerAddress,
    open,
    reverseName,
    selectedName,
  })
  const {
    domains,
    isLoading,
    hasForwardAddressError,
    hasResolvingNamesError,
    isSelectedNameOffered,
    selectedProtocol,
  } = nameList

  const { isSuccess: recordsSettled, isError: isRecordsError } = useQuery({
    ...profileRecordsQuery(selectedName ?? ''),
    enabled: open && isSelectedNameOffered,
  })
  // The resolver set-up and ETH address writes the dialog sends first.
  const [preparationTxId, setPreparationTxId] = useState<string>()
  const isPreparationAwaitingWallet = useSelector(
    preparationTxId
      ? transactionManager.getTransaction(preparationTxId)
      : undefined,
    isAwaitingWalletSignature,
  )
  const updateEthAddressMutation = useUpdateEthAddressMutation({
    account,
    chainId,
    connector,
    selectedName,
    onTxId: setPreparationTxId,
  })
  const setupResolverMutation = useSetupResolverMutation({
    account,
    chainId,
    connector,
    selectedName,
    onTxId: setPreparationTxId,
  })

  // Probe whether this wallet can write to the selected name's resolver.
  const resolverWriteAccess = useQuery({
    ...resolverWriteAccessQuery(
      selectedName ?? undefined,
      (account.ownerAddress as Address | null) ?? undefined,
    ),
    enabled: open && isSelectedNameOffered,
  })

  // Set selected name to current primary on mount
  useEffect(() => {
    if (reverseName && !selectedName) {
      setSelectedName(reverseName)
    }
  }, [reverseName, selectedName])

  const handleSelectName = (name: string) => {
    if (!isSubmitting && !isPreparing) {
      updateEthAddressMutation.reset()
      setupResolverMutation.reset()
      setPreparationError(null)
      setConfirmation(null)
      setSelectedName(name)
    }
  }

  const readPreparation = async (
    name: string,
    ownerAddress: Address,
  ): Promise<PrimaryNamePreparation | null> => {
    setPreparationError(null)
    setIsCheckingPreparation(true)
    try {
      return await getPrimaryNamePreparation(
        publicClient as PublicClient,
        name,
        ownerAddress,
      )
    } catch (error) {
      setPreparationError(
        error instanceof Error ? error : new Error(String(error)),
      )
      return null
    } finally {
      setIsCheckingPreparation(false)
    }
  }

  const readV1SetupError = async (
    name: string,
    hasResolver: boolean,
  ): Promise<Error> => {
    setIsCheckingPreparation(true)
    const isUnreachable =
      !hasResolver &&
      (await hasV1RegistryResolver(publicClient as PublicClient, name).catch(
        () => false,
      ))
    setIsCheckingPreparation(false)
    return new Error(
      isUnreachable
        ? t`${name} no longer resolves, usually because its parent name expired or was upgraded to ENSv2 without it, so it can’t be a primary name.`
        : t`${name} needs a resolver this wallet can write before it can be a primary name, and setting one up here only works for ENSv2 names. Upgrade it first, or set its resolver in the ENSv1 app.`,
    )
  }

  // Say why a resolver setup can't complete here instead of walking into it.
  const readSetupBlocker = async (
    preparation: PrimaryNamePreparation,
    name: string,
  ): Promise<Error | null> => {
    if (preparation.kind !== 'setup-resolver') return null
    if (preparation.hasOffchainResolver)
      return new Error(
        t`${name} uses an offchain resolver, so its ETH address is set with that resolver’s provider. Point it at this wallet there, then try again.`,
      )
    // Setting up a resolver goes through the v2 registry, so an ENSv1 name
    // with no resolver this wallet can write has no path here.
    if (selectedProtocol === 'v1')
      return readV1SetupError(name, preparation.hasResolver)
    return null
  }

  const applyPreparation = async (preparation: PrimaryNamePreparation) => {
    if (preparation.kind === 'setup-resolver') {
      await setupResolverMutation.mutateAsync()
    } else if (preparation.kind === 'update-eth-address') {
      await updateEthAddressMutation.mutateAsync(preparation)
    }
  }

  const submitPreparedName = async (
    preparation: PrimaryNamePreparation,
    name: string,
    ownerAddress: Address,
  ) => {
    try {
      await applyPreparation(preparation)
    } catch {
      return
    }

    try {
      await submitPrimaryName({ name, owner: ownerAddress })
    } catch {
      // Error surfaced via isError / primaryNameErrorMessage.
    }
  }

  const runConfirm = async (confirmed?: PrimaryNameConfirmation) => {
    if (!selectedName || !account.ownerAddress || !isSelectedNameOffered) return

    if (
      confirmed &&
      !isConfirmationForSelection(
        confirmed,
        selectedName,
        account.ownerAddress as Address,
      )
    ) {
      setConfirmation(null)
      return
    }

    if (!hasOwnerWallet(account.walletClient, account.ownerAddress)) {
      toast.error(t`Wallet isn’t ready yet. Try again in a moment.`)
      return
    }

    const preparation = await readPreparation(
      selectedName,
      account.ownerAddress as Address,
    )
    if (!preparation) {
      setConfirmation(null)
      return
    }

    const setupBlocker = await readSetupBlocker(preparation, selectedName)
    if (setupBlocker) {
      setConfirmation(null)
      setPreparationError(setupBlocker)
      return
    }

    if (needsPrimaryNameConfirmation(preparation, confirmed)) {
      setConfirmation({
        ...preparation,
        name: selectedName,
        ownerAddress: account.ownerAddress as Address,
      })
      return
    }

    setConfirmation(null)
    await submitPreparedName(
      preparation,
      selectedName,
      account.ownerAddress as Address,
    )
  }

  const handleConfirm = () => {
    void runConfirm()
  }

  const handleCancel = () => {
    if (!isSubmitting) {
      setConfirmation(null)
      setOpen(false)
      setSelectedName(reverseName ?? null)
    }
  }

  const hasChanges = selectedName !== reverseName

  const isPreparing =
    isCheckingPreparation ||
    updateEthAddressMutation.isPending ||
    setupResolverMutation.isPending
  const isBusy = isSubmitting || isPreparing
  const isWalletPromptOpen = useIsWalletPromptOpen()
  const confirmButtonStage = getConfirmButtonStage({
    // The smart-account path signs inside its intent, seen only on the wallet client.
    isAwaitingWallet:
      isAwaitingWallet ||
      isPreparationAwaitingWallet ||
      (isBusy && isWalletPromptOpen),
    settingUpResolver: setupResolverMutation.isPending,
    settingEthAddress: updateEthAddressMutation.isPending,
    isSubmitting,
  })
  const confirmDisabled = isConfirmBlocked({
    isSubmitting,
    isPreparing,
    resolverAccessSettled: resolverWriteAccess.isSuccess,
    recordsSettled,
    hasChanges,
    selectedName: isSelectedNameOffered ? selectedName : null,
  })
  const actionErrorMessage =
    // Probe failures first: both choose the branch, so neither can be silent —
    // confirm is disabled and nothing else would say why.
    match({ isRecordsError, isAccessError: resolverWriteAccess.isError })
      .with(
        { isRecordsError: true },
        () =>
          t`Couldn’t load this name’s records. Please try again in a moment.`,
      )
      .with(
        { isAccessError: true },
        () =>
          t`Couldn’t check this name’s resolver. Please try again in a moment.`,
      )
      .otherwise(() => undefined) ??
    getSetupResolverErrorMessage(setupResolverMutation.error, {
      notAuthorized: t`Your wallet does not have permission to change the resolver for this name. For a subname, the parent name’s owner controls this.`,
      notReady: t`The replacement resolver could not be verified. Please try again.`,
    }) ??
    preparationError?.message ??
    updateEthAddressMutation.error?.message ??
    primaryNameErrorMessage ??
    (hasForwardAddressError
      ? t`Couldn’t load this name’s records. Please try again in a moment.`
      : undefined)

  return (
    <>
      <Dialog onOpenChange={setOpen} open={open}>
        {children ? <DialogTrigger asChild>{children}</DialogTrigger> : null}
        <DialogContent
          className="flex max-h-[90dvh] max-w-125 flex-col overflow-hidden sm:h-[min(90dvh,50rem)]"
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <DialogHeader>
            <DialogTitle className="text-[24px] text-foreground">
              <Trans>Choose Primary Name</Trans>
            </DialogTitle>
            <DialogDescription className="font-sans text-muted-foreground text-sm">
              <Trans>
                Your wallet address can only have one primary ENS name, which
                will display instead of your wallet address across apps and
                wallets.
              </Trans>
            </DialogDescription>
          </DialogHeader>

          <div className="mt-4 flex min-h-0 flex-1 flex-col gap-4">
            <PrimaryNameSearch
              disabled={isBusy}
              onChange={nameList.onSearchChange}
              value={nameList.searchQuery}
            />
            {/* Names List */}
            <div
              aria-busy={isLoading}
              className="flex h-80 min-h-0 flex-col gap-2 overflow-y-auto pr-1 sm:h-auto sm:flex-1"
            >
              {match({ isLoading, domains, hasForwardAddressError })
                .with({ isLoading: true }, () => <PrimaryNameSkeletonList />)
                .with({ domains: [], hasForwardAddressError: true }, () => null)
                .with({ domains: [] }, () => (
                  <div className="py-8 text-center font-sans text-muted-foreground text-sm">
                    <Trans>No names found</Trans>
                  </div>
                ))
                .otherwise(({ domains }) =>
                  domains.map((domain) => (
                    <PrimaryNameOption
                      domain={domain}
                      isSubmitting={isBusy}
                      isUnreachable={nameList.unreachableNames.has(
                        resolveDomainLabel(domain),
                      )}
                      key={domain.id}
                      onSelectName={handleSelectName}
                      selectedName={selectedName}
                    />
                  )),
                )}
            </div>

            <MissingResolvingNamesNotice
              hasFailed={hasResolvingNamesError}
              isLoading={isLoading}
            />

            <PrimaryNameListFooter
              disabled={isBusy}
              pagination={nameList}
              selectedName={selectedName}
            />

            {/* Error Message */}
            <PrimaryNameErrorNotice errorMessage={actionErrorMessage} />
            {/* Action Buttons */}
            <div className="flex shrink-0 gap-3">
              <Button
                className="h-12 flex-1 rounded-xs border-ens-white bg-ens-white font-mono text-ens-blue text-sm uppercase tracking-wider transition-colors hover:bg-ens-white/80 disabled:border-border disabled:bg-ens-white disabled:text-muted-foreground"
                disabled={isBusy}
                onClick={handleCancel}
                variant="outline"
              >
                <Trans>Cancel</Trans>
              </Button>
              <Button
                className={cn(
                  'h-12 flex-1 rounded-xs border-ens-blue bg-ens-blue font-mono text-sm text-white uppercase tracking-wider transition-colors hover:bg-ens-blue-hover disabled:border-border disabled:bg-ens-white disabled:text-muted-foreground',
                  // The wallet prompt is longer than the button, so it wraps
                  confirmButtonStage === 'awaiting-wallet' &&
                    'h-auto min-h-12 whitespace-normal py-2',
                )}
                disabled={confirmDisabled}
                onClick={handleConfirm}
              >
                <ConfirmButtonLabel stage={confirmButtonStage} />
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <EthAddressConfirmDialog
        confirmation={confirmation}
        onConfirm={() => {
          if (confirmation) void runConfirm(confirmation)
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setConfirmation(null)
        }}
      />
      <HcaFundingConfirmDialog
        description={() => (
          <Trans>Setting a primary name is paid in USDC.</Trans>
        )}
        lines={({ quotedFeeUsdc }) => [
          { label: <Trans>Network fee</Trans>, amount: quotedFeeUsdc },
        ]}
        onApprove={approveFunding}
        onDecline={declineFunding}
        prompt={fundingPrompt}
        title={<Trans>Approve the network fee?</Trans>}
      />

      <ResolverSetupConfirmDialog
        intent="primary-name"
        onConfirm={() => {
          if (confirmation) void runConfirm(confirmation)
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setConfirmation(null)
        }}
        open={confirmation?.kind === 'setup-resolver'}
        replaces={getResolverSetupReplacement(confirmation)}
      >
        <EthAddressUpdateNotice
          existingEthAddress={confirmation?.existingEthAddress ?? null}
          ownerAddress={confirmation?.ownerAddress ?? null}
        />
      </ResolverSetupConfirmDialog>
    </>
  )
}
