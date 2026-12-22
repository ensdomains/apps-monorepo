import { createAnalyticsFlowId } from '@ens-apps/utils/posthog/flowId'
import { useQuery } from '@tanstack/react-query'
import { useBlocker } from '@tanstack/react-router'
import { AlertCircle, UserCheck, Wallet } from 'lucide-react'
import { useState } from 'react'
import type { Address } from 'viem'
import { useConnection } from 'wagmi'
import { InvalidNameMessage } from '@/components/InvalidNameMessage'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { MessageCard } from '@/components/ui/message-card'
import { getNameAvailabilityQueryOptions } from '@/features/profile/hooks/useNameAvailability'
import { useInheritedResolverSummary } from '@/features/register/hooks/useInheritedResolverSummary'
import { useRegistrationFlowView } from '@/features/register/hooks/useRegistrationFlowView'
import { useRegistrationResolverChoice } from '@/features/register/hooks/useRegistrationResolverChoice'
import { useRegistrationResume } from '@/features/register/hooks/useRegistrationResume'
import { useRegistrationSuccessRedirect } from '@/features/register/hooks/useRegistrationSuccessRedirect'
import { useRegistrationTransactions } from '@/features/register/hooks/useRegistrationTransactions'
import { getDurationInSecondsFromYears } from '@/features/register/utils/registrationDuration'
import { shouldShowNameTaken } from '@/features/register/utils/registrationPage'
import { ResolverChoiceField } from '@/features/resolver/components/ResolverChoiceField'
import { TransactionModal } from '@/features/transaction-manager/components/TransactionModal'
import { useTransactionModal } from '@/features/transaction-manager/hooks/useTransactionModal'
import { useConnectModal } from '@/features/wallet/ConnectModalProvider'
import { usePreventUnload } from '@/hooks/usePreventUnload'
import { truncateAddress } from '@/utils/formatting/truncateAddress'
import {
  validateNameLength,
  validateRegistrableEthName,
} from '@/utils/token/nameValidation'
import { InheritedResolverNotice } from './InheritedResolverNotice'
import { PaymentTokenSection } from './PaymentTokenSection'
import { RegisterNameForm } from './RegisterNameForm'
import { RegisterNameCheckoutSummary } from './RegisterNameSummary'

type RegisterNameProps = {
  readonly name: string
}

export const RegisterName = ({ name }: RegisterNameProps) => {
  const [analyticsFlowId] = useState(createAnalyticsFlowId)
  const [duration, setDuration] = useState<number>(() =>
    getDurationInSecondsFromYears(1),
  )

  const { isConnected, address } = useConnection()
  const { openConnectModal } = useConnectModal()
  const { openModal, isOpen: isModalOpen } = useTransactionModal()
  const resolver = useRegistrationResolverChoice({
    name,
    isAttemptOpen: isModalOpen,
  })

  const {
    transactions,
    isRegistering,
    hasActiveRun,
    isEthAddressRetryAhead,
    suspendableRunOwner,
    suspendFlow,
    isSuccess,
    paid,
    startFlow,
    resumeFlow,
    walletResolverAddress,
    walletResolverCode,
  } = useRegistrationTransactions({
    name,
    duration,
    analyticsFlowId,
    // Null, not absent: an unresolved choice must stop the run, not become the wallet's resolver.
    resolverChoice: resolver.runResolverChoice ?? null,
  })
  const inheritedResolver = useInheritedResolverSummary({
    resolver: walletResolverAddress,
    wallet: address,
    code: walletResolverCode,
    isRunActive: hasActiveRun,
    isChoiceResolved: resolver.runResolverChoice !== undefined,
  })

  const resume = useRegistrationResume({
    name,
    onResume: (run) => {
      if (!resumeFlow(run)) return false
      // The run registers for the duration it committed to.
      setDuration(Number(run.record.context.duration))
      openModal()
      return true
    },
    suspendableRunOwner,
    onSuspend: suspendFlow,
  })

  const registrableEthError = validateRegistrableEthName(name)
  const nameLengthError = validateNameLength(name)
  const isNameValid = !registrableEthError && !nameLengthError

  const {
    data: availability,
    isLoading,
    isError,
    refetch,
  } = useQuery({
    ...getNameAvailabilityQueryOptions({ name }),
    enabled: Boolean(name) && isNameValid,
    refetchInterval: isSuccess ? false : 5000,
  })

  useRegistrationSuccessRedirect({
    name,
    durationSeconds: duration,
    isSuccess,
    paid,
  })

  const isNameTaken =
    !isLoading && !isError && availability && !availability.isAvailable

  useRegistrationFlowView({
    name,
    flowId: analyticsFlowId,
    isVisible:
      isNameValid &&
      !isLoading &&
      !isError &&
      !isNameTaken &&
      !isRegistering &&
      !hasActiveRun &&
      !isSuccess,
    isPaymentVisible: isConnected,
  })

  // Prevent navigation during registration
  useBlocker({
    shouldBlockFn: () => {
      if (!isRegistering) return false
      const shouldLeave = confirm(
        'Your registration is in progress. Leaving will cancel it and you could lose your commitment. Are you sure you want to leave?',
      )
      return !shouldLeave
    },
  })
  usePreventUnload(isRegistering)

  const handleConfirm = (selectedTokenAddress: Address, tokenPrice: bigint) => {
    resolver.confirmResolverChoice()
    startFlow(selectedTokenAddress, tokenPrice)
    openModal()
  }

  if (registrableEthError) {
    return (
      <InvalidNameMessage
        title="Invalid name"
        description={registrableEthError}
      />
    )
  }

  if (nameLengthError) {
    return (
      <InvalidNameMessage
        title="Name too short"
        description={nameLengthError}
      />
    )
  }

  if (isLoading) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <LoadingSpinner />
      </div>
    )
  }

  if (isError) {
    return (
      <MessageCard
        variant="danger"
        icon={<AlertCircle className="size-6" strokeWidth={1.5} />}
        title="Could not check availability"
        description={
          <div>
            <p>
              We couldn&apos;t verify if this name is available. Please try
              again.
            </p>
          </div>
        }
        actionButton={{
          label: 'Try again',
          onClick: () => refetch(),
        }}
      />
    )
  }

  if (
    shouldShowNameTaken({
      isNameTaken: Boolean(isNameTaken),
      isRegistering,
      isSuccess,
      isEthAddressRetryAhead,
    })
  ) {
    return (
      <MessageCard
        icon={<UserCheck className="size-6" strokeWidth={1.5} />}
        title={`${name} is already registered`}
        description={
          <div>
            <p>
              This name is already registered. View its profile to see details
              and records.
            </p>
          </div>
        }
        actionButton={{
          label: `View ${name}`,
          href: `/${name}`,
        }}
      />
    )
  }

  return (
    <main className="flex-1 mx-auto w-full max-w-xl px-4 py-8 flex flex-col gap-4">
      {isSuccess ? (
        <div className="flex-1 flex items-center justify-center">
          <LoadingSpinner title="Finishing registration..." />
        </div>
      ) : (
        <>
          {resume.status === 'await-owner' && (
            <Alert variant="warning">
              <Wallet />
              <AlertTitle>Unfinished registration</AlertTitle>
              <AlertDescription>
                Connect wallet {truncateAddress(resume.owner)} to resume
                registering {name}. Starting over from another wallet would
                abandon the commitment already paid for.
              </AlertDescription>
            </Alert>
          )}
          <RegisterNameForm
            name={name}
            duration={duration}
            setDuration={setDuration}
            disabled={isRegistering}
          />
          <RegisterNameCheckoutSummary name={name} duration={duration} />
          {resolver.defaultResolver && !hasActiveRun && (
            <ResolverChoiceField
              label={`Resolver for ${name}`}
              draft={resolver.draft}
              onDraftChange={resolver.setDraft}
              defaultResolver={resolver.defaultResolver}
              otherResolvers={resolver.otherResolvers}
              otherResolversStatus={resolver.otherResolversStatus}
              allowCreate
              problem={
                resolver.outcome?.kind === 'blocked'
                  ? resolver.outcome.problem
                  : null
              }
              disabled={isRegistering}
            />
          )}
          {inheritedResolver && (
            <InheritedResolverNotice name={name} summary={inheritedResolver} />
          )}
          <PaymentTokenSection
            // The section snapshots the selected token WITH its quote, and the
            // quote is duration-keyed — remount on duration change so a stale
            // (lower) quote can never be carried into the approval.
            key={duration}
            name={name}
            duration={duration}
            onConfirm={handleConfirm}
            onConnectWallet={openConnectModal}
            isConnected={isConnected}
            isRegistering={isRegistering}
            onViewProgress={hasActiveRun ? openModal : undefined}
            isStartBlocked={!resolver.resolverChoice}
          />
          <TransactionModal transactions={transactions} />
        </>
      )}
    </main>
  )
}
