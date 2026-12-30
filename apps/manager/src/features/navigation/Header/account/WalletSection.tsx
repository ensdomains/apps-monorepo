import { Trans, useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useSelector } from '@xstate/store-react'
import {
  ArrowDownToLine,
  ShieldAlert,
  ShieldCheck,
  WalletIcon,
} from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { match, P } from 'ts-pattern'
import { useAccount } from 'wagmi'
import { MSymbol } from '@/components/ui/material-symbol'
import { RevokeSessionsModal } from '@/features/wallet/components/RevokeSessionsModal'
import { WithdrawLeftoverFundsModal } from '@/features/wallet/components/WithdrawLeftoverFundsModal'
import { useLeftoverFunds } from '@/features/wallet/hooks/useLeftoverFunds'
import { formatLeftoverFunds } from '@/features/wallet/service/leftoverFunds'
import { useCopyFeedback } from '@/hooks/useCopyFeedback'
import { useSmartAccountContext } from '@/lib/smart-account'
import { truncateAddress } from '@/lib/utils'
import { useWalletDisconnect } from '@/lib/wallet'
import { getIsSafeWalletQueryOptions } from '@/lib/wallet/safe'
import { backendAuthStore } from '@/utils/backend-client'
import { isFeatureEnabled } from '@/utils/feature-flags'
import { AccountMenuItemButton, AccountMenuItemStatus } from './AccountMenuItem'

type WalletSectionProps = {
  readonly onAction: () => void
}

export const WalletSection = ({ onAction }: WalletSectionProps) => {
  const { t } = useLingui()
  const {
    accountAddress,
    ownerAddress,
    isLoading,
    hasActiveSession,
    isEnablingSession,
    isAwaitingSessionSignature,
    enableSession,
    isRevokingSession,
    isAwaitingRevokeSignature,
    revokeError,
    revokeErrorReason,
    revokeSession,
    isSessionAccessReset,
  } = useSmartAccountContext()
  const [isRevokeOpen, setIsRevokeOpen] = useState(false)
  const [isWithdrawOpen, setIsWithdrawOpen] = useState(false)
  const leftoverFunds = useLeftoverFunds()
  const leftoverFundsLabel = leftoverFunds.leftover?.funds.length
    ? formatLeftoverFunds(leftoverFunds.leftover.funds)
    : null
  const { address: connectedAddress, connector } = useAccount()
  // A Safe can't sign for its HCA, so it gets no smart-session controls.
  const { data: isSafeWallet } = useQuery({
    ...getIsSafeWalletQueryOptions({ connector, address: connectedAddress }),
    enabled: !!connector,
  })
  const { copied, copy } = useCopyFeedback()
  const shouldShowSiweButton = useSelector(
    backendAuthStore,
    (state) =>
      state.context.authKey === undefined &&
      state.context.modalDismissed === true,
  )
  const { disconnect, isDisconnecting } = useWalletDisconnect()

  const handleDisconnect = async () => {
    await disconnect()
    onAction()
  }

  // Revoke first: it is the urgent step, and funds left behind can still be
  // withdrawn from the menu. Only a failed reset keeps the dialog open.
  // Withdraw unconditionally: the label may still be loading, and the
  // withdrawal re-reads the balance and sends nothing for an empty account,
  // or while a pending registration still needs the funds.
  const handleRevokeSessions = async (options?: { deployFirst?: boolean }) => {
    const revoked = await revokeSession(options)
    if (!revoked) return false
    const outcome = await leftoverFunds.withdraw()
    match(outcome)
      .with({ status: 'withdrawn' }, () => {})
      .with({ status: 'held' }, ({ registrationName }) =>
        toast.info(
          t`Smart session access was reset. Your smart account's funds stay there until your registration of ${registrationName} completes.`,
        ),
      )
      .otherwise(() =>
        toast.error(
          t`Smart session access was reset, but your leftover funds are still in your smart account. Use "Withdraw leftover funds" to get them back.`,
        ),
      )
    onAction()
    return true
  }

  // The one ENABLE signature. A decline leaves the row as is; a failure says why.
  const handleEnableSessions = async () => {
    const outcome = await enableSession()
    if (outcome.status === 'enabled') onAction()
    if (outcome.status === 'failed') toast.error(outcome.message)
  }

  return (
    <>
      {/* Show the user's wallet address, never the HCA (WEB-678). The live
          wagmi account comes first: the machine's ownerAddress can be stale
          for a render during a wallet switch. */}
      {match({
        walletAddress: connectedAddress ?? ownerAddress ?? accountAddress,
        isLoading,
      })
        .with({ walletAddress: P.nonNullable }, ({ walletAddress }) => (
          <AccountMenuItemButton
            onClick={() => copy(walletAddress)}
            prefix={
              <>
                <span className="flex group-hover:hidden group-focus-visible:hidden">
                  <MSymbol
                    className="ms-opsz-20"
                    symbol="account_balance_wallet"
                  />
                </span>
                <span className="hidden group-hover:flex group-focus-visible:flex">
                  <MSymbol className="ms-opsz-20" symbol="content_copy" />
                </span>
              </>
            }
            title={t`Copy wallet address`}
          >
            {copied ? (
              <Trans>Copied!</Trans>
            ) : (
              <span className="font-mono">
                {truncateAddress(walletAddress)}
              </span>
            )}
          </AccountMenuItemButton>
        ))
        .with({ isLoading: true }, () => (
          <AccountMenuItemStatus
            aria-busy="true"
            aria-live="polite"
            className="text-ens-quartz-400"
            prefix={
              <span className="size-3 animate-spin rounded-full border-2 border-ens-blue border-t-transparent" />
            }
          >
            <Trans>Deploying smart account…</Trans>
          </AccountMenuItemStatus>
        ))
        .otherwise(() => null)}

      {shouldShowSiweButton && (
        <AccountMenuItemButton
          className="text-ens-lapis-core"
          onClick={() => {
            backendAuthStore.trigger.resetModal()
            onAction()
          }}
          prefix={<WalletIcon className="size-5 text-ens-lapis-core" />}
        >
          <Trans>Verify wallet ownership</Trans>
        </AccountMenuItemButton>
      )}

      {/* Reset is offered without a local session too: a leaked session lives on
          another device, so a fresh browser is where its owner revokes it.
          Right after a reset there is nothing left to revoke until a new
          session is signed, so a second one would only spend gas. */}
      {accountAddress && !isFeatureEnabled('USE_EOA') && !isSafeWallet && (
        <>
          <AccountMenuItemStatus
            className="text-ens-quartz-400"
            prefix={
              <MSymbol
                className="ms-opsz-20"
                symbol={hasActiveSession ? 'fingerprint' : 'flash_off'}
              />
            }
          >
            {hasActiveSession ? (
              <Trans>Smart sessions on</Trans>
            ) : (
              <Trans>Smart sessions off</Trans>
            )}
          </AccountMenuItemStatus>
          {!hasActiveSession && (
            <AccountMenuItemButton
              disabled={isEnablingSession}
              onClick={() => void handleEnableSessions()}
            >
              {match({ isAwaitingSessionSignature, isEnablingSession })
                .with({ isAwaitingSessionSignature: true }, () => (
                  // The menu row truncates; this instruction must be read whole
                  <span className="whitespace-normal">
                    <Trans>Switch over to your wallet to confirm</Trans>
                  </span>
                ))
                .with({ isEnablingSession: true }, () => (
                  <Trans>Enabling smart sessions…</Trans>
                ))
                .otherwise(() => (
                  <Trans>Enable smart sessions</Trans>
                ))}
            </AccountMenuItemButton>
          )}
          <AccountMenuItemButton
            disabled={isRevokingSession || isSessionAccessReset}
            onClick={() => setIsRevokeOpen(true)}
            prefix={
              isSessionAccessReset ? (
                <ShieldCheck className="size-5" />
              ) : (
                <ShieldAlert className="size-5" />
              )
            }
          >
            {isSessionAccessReset ? (
              <Trans>Smart session access reset</Trans>
            ) : (
              <Trans>Reset smart session access</Trans>
            )}
          </AccountMenuItemButton>
          <AccountMenuItemButton
            disabled={leftoverFunds.isWithdrawing}
            onClick={() => setIsWithdrawOpen(true)}
            prefix={<ArrowDownToLine className="size-5" />}
          >
            <Trans>Withdraw leftover funds</Trans>
          </AccountMenuItemButton>
        </>
      )}

      <RevokeSessionsModal
        errorMessage={revokeError}
        isAwaitingWallet={
          isAwaitingRevokeSignature || leftoverFunds.isAwaitingWallet
        }
        isRevoking={isRevokingSession}
        isUndeployed={revokeErrorReason === 'not-deployed'}
        isWithdrawing={leftoverFunds.isWithdrawing}
        leftoverFunds={leftoverFundsLabel}
        leftoverFundsHeldFor={
          leftoverFunds.leftover?.heldForRegistration ?? null
        }
        onOpenChange={setIsRevokeOpen}
        onRevokeSessions={handleRevokeSessions}
        open={isRevokeOpen}
      />

      <WithdrawLeftoverFundsModal
        errorMessage={leftoverFunds.withdrawError}
        isAwaitingWallet={leftoverFunds.isAwaitingWallet}
        isError={leftoverFunds.isError}
        isLoading={leftoverFunds.isLoading}
        isWithdrawing={leftoverFunds.isWithdrawing}
        leftover={leftoverFunds.leftover}
        onContinueRegistration={() => {
          setIsWithdrawOpen(false)
          onAction()
        }}
        onOpenChange={setIsWithdrawOpen}
        onWithdraw={async () => {
          const outcome = await leftoverFunds.withdraw()
          if (outcome.status !== 'withdrawn') return false
          toast.success(t`Your leftover funds are back in your wallet.`)
          onAction()
          return true
        }}
        open={isWithdrawOpen}
      />

      <AccountMenuItemButton
        onClick={() => void handleDisconnect()}
        prefix={
          isDisconnecting ? (
            <span className="size-4 animate-spin rounded-full border-2 border-ens-blue border-t-transparent" />
          ) : null
        }
      >
        <Trans>Disconnect</Trans>
      </AccountMenuItemButton>
    </>
  )
}
