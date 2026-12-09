import { Trans } from '@lingui/react/macro'
import { match } from 'ts-pattern'
import { Button } from '@/components/ui/button'
import {
  primaryActionClassName,
  tertiaryActionClassName,
} from '@/features/profile/components/view/ProfileAction.styles'
import { cn } from '@/lib/utils'

// The wallet prompt is wider than the mobile bar, so it wraps there
const walletPromptActionClassName =
  'h-auto min-h-11 min-w-0 shrink whitespace-normal py-2 text-center leading-snug'

export type PublishActionState = 'idle' | 'publishing' | 'awaitingWallet'

export const getPublishActionState = ({
  isPublishing,
  isAwaitingWalletSignature,
}: {
  readonly isPublishing: boolean
  readonly isAwaitingWalletSignature: boolean
}): PublishActionState => {
  if (!isPublishing) return 'idle'
  return isAwaitingWalletSignature ? 'awaitingWallet' : 'publishing'
}

interface EditProfilePreviewActionsProps {
  readonly publishState: PublishActionState
  readonly isPublishDisabled: boolean
  readonly onDiscard: () => void
  readonly onEdit: () => void
  readonly onPublish: () => void
}

export const EditProfilePreviewActions = ({
  publishState,
  isPublishDisabled,
  onDiscard,
  onEdit,
  onPublish,
}: EditProfilePreviewActionsProps) => {
  const isPublishing = publishState !== 'idle'
  return (
    <>
      <Button
        className={tertiaryActionClassName}
        disabled={isPublishing}
        onClick={onDiscard}
        type="button"
        variant="ghost"
      >
        <Trans>Discard</Trans>
      </Button>
      <Button
        className={tertiaryActionClassName}
        disabled={isPublishing}
        onClick={onEdit}
        type="button"
        variant="ghost"
      >
        <Trans>Edit</Trans>
      </Button>
      <Button
        className={cn(
          primaryActionClassName,
          publishState === 'awaitingWallet' && walletPromptActionClassName,
        )}
        disabled={isPublishing || isPublishDisabled}
        onClick={onPublish}
        type="button"
        variant="blue"
      >
        {match(publishState)
          .with('awaitingWallet', () => (
            <Trans>Switch over to your wallet to confirm</Trans>
          ))
          .with('publishing', () => <Trans>Publishing…</Trans>)
          .with('idle', () => (
            <>
              <span className="xl:hidden">
                <Trans>Publish</Trans>
              </span>
              <span className="hidden xl:inline">
                <Trans>Publish changes</Trans>
              </span>
            </>
          ))
          .exhaustive()}
      </Button>
    </>
  )
}
