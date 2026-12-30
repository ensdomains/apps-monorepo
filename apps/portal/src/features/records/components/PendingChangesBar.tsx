import { useHotkey } from '@tanstack/react-hotkeys'
import { AlertCircle, Loader2, RefreshCw, Save, X } from 'lucide-react'
import { Button } from '@/components/ui/button'

export const PendingChangesBar = ({
  updatesCount,
  changesCount,
  onSave,
  onDiscard,
  onDismissError,
  isSaving = false,
  isSyncing = false,
  isSwitchingChain = false,
  isWrongChain = false,
  isConnected = true,
  errorMessage,
  hasValidationErrors = false,
  missingOriginal = false,
  hasDisallowedChanges = false,
}: {
  updatesCount: number
  changesCount: number
  onSave: () => void
  onDiscard: () => void
  onDismissError?: () => void
  isSaving?: boolean
  isSyncing?: boolean
  isSwitchingChain?: boolean
  isWrongChain?: boolean
  isConnected?: boolean
  errorMessage?: string
  hasValidationErrors?: boolean
  missingOriginal?: boolean
  hasDisallowedChanges?: boolean
}) => {
  const isBlocked =
    hasValidationErrors || hasDisallowedChanges || missingOriginal
  const canSave = changesCount > 0 && !isBlocked && !isSaving
  useHotkey('Mod+S', onSave, { enabled: canSave })

  const saveButtonLabel = (() => {
    if (!isConnected) return 'Connect Wallet'
    if (isSwitchingChain) return 'Switching...'
    if (isWrongChain) return 'Switch Network'
    if (isSaving) return `Saving...`
    return `Save ${changesCount} ${changesCount === 1 ? 'change' : 'changes'}`
  })()

  if (changesCount === 0 && !isSyncing && !errorMessage) return null

  // Syncing state (after transaction, waiting for indexer)
  if (isSyncing) {
    return (
      <div className="sticky bottom-6 flex justify-center px-6 pointer-events-none">
        <div className="bg-card border border-border rounded-sm shadow-lg px-4 py-2 flex items-center gap-4 pointer-events-auto">
          <RefreshCw className="size-4 animate-spin" />
          <span className="text-p text-muted-foreground">
            Syncing changes... This may take a few seconds.
          </span>
        </div>
      </div>
    )
  }

  // Error state - show error with retry option
  if (errorMessage) {
    return (
      <div className="sticky bottom-6 flex justify-center px-6 pointer-events-none">
        <div className="bg-danger-fill border border-destructive/40 rounded-sm shadow-lg px-4 py-2 flex items-center gap-4 pointer-events-auto">
          <AlertCircle className="size-4 text-destructive shrink-0" />
          <span className="text-p text-danger-text">{errorMessage}</span>
          {onDismissError && (
            <Button
              variant="outline"
              size="sm"
              onClick={onDismissError}
              className="rounded-sm shrink-0"
            >
              Dismiss
            </Button>
          )}
          <Button size="sm" onClick={onSave} className="rounded-sm shrink-0">
            Retry
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="sticky bottom-6 flex justify-center px-6 pointer-events-none">
      <div className="bg-card border border-border rounded-sm shadow-lg px-4 py-2 flex items-center gap-4 pointer-events-auto">
        <span className="text-base text-muted-foreground">
          <span className="font-medium">{updatesCount} </span>
          {updatesCount === 1 ? 'update' : 'updates'}
        </span>
        {missingOriginal && (
          <span role="alert" className="text-p text-danger-text">
            A changed record is missing. Wait for the full list or discard your
            changes.
          </span>
        )}
        {hasValidationErrors && (
          <span className="text-p text-danger-text flex items-center gap-1">
            <AlertCircle className="size-3" />
            Fix validation errors to save
          </span>
        )}
        {hasDisallowedChanges && (
          <span className="text-p text-danger-text flex items-center gap-1">
            <AlertCircle className="size-3" />
            Your wallet can no longer save some of these changes
          </span>
        )}
        <Button
          variant="outline"
          onClick={onDiscard}
          className="rounded-sm"
          disabled={isSaving}
        >
          Discard
          <X className="size-4 ml-1" />
        </Button>
        <Button disabled={isBlocked} onClick={onSave} className="rounded-sm">
          {isSaving ? (
            <>
              {saveButtonLabel}
              <Loader2 className="size-4 ml-1 animate-spin" />
            </>
          ) : isSwitchingChain ? (
            <>
              {saveButtonLabel}
              <Loader2 className="size-4 ml-1 animate-spin" />
            </>
          ) : (
            <>
              {saveButtonLabel}
              <Save className="size-4 ml-1" />
            </>
          )}
        </Button>
      </div>
    </div>
  )
}
