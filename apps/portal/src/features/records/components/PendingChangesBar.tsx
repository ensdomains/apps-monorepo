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
  hasDisallowedChanges?: boolean
}) => {
  const isBlocked = hasValidationErrors || hasDisallowedChanges
  const canSave = changesCount > 0 && !isBlocked && !isSaving
  useHotkey('Mod+S', onSave, { enabled: canSave })

  const saveButtonLabel = (() => {
    if (!isConnected) return 'Connect Wallet'
    if (isSwitchingChain) return 'Switching...'
    if (isWrongChain) return 'Switch Network'
    if (isSaving) return 'Saving...'
    return `Save ${changesCount} ${changesCount === 1 ? 'change' : 'changes'}`
  })()

  if (changesCount === 0 && !isSyncing && !errorMessage) return null

  // Syncing state (after transaction, waiting for indexer)
  if (isSyncing) {
    return (
      <div className="pointer-events-none sticky bottom-6 flex justify-center px-6">
        <div className="pointer-events-auto flex items-center gap-4 rounded-sm border border-border bg-card px-4 py-2 shadow-lg">
          <RefreshCw className="size-4 animate-spin" />
          <span className="text-muted-foreground text-p">
            Syncing changes... This may take a few seconds.
          </span>
        </div>
      </div>
    )
  }

  // Error state - show error with retry option
  if (errorMessage) {
    return (
      <div className="pointer-events-none sticky bottom-6 flex justify-center px-6">
        <div className="pointer-events-auto flex items-center gap-4 rounded-sm border border-destructive/40 bg-danger-fill px-4 py-2 shadow-lg">
          <AlertCircle className="size-4 shrink-0 text-destructive" />
          <span className="text-danger-text text-p">{errorMessage}</span>
          {onDismissError && (
            <Button
              variant="outline"
              size="sm"
              onClick={onDismissError}
              className="shrink-0 rounded-sm"
            >
              Dismiss
            </Button>
          )}
          <Button size="sm" onClick={onSave} className="shrink-0 rounded-sm">
            Retry
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="pointer-events-none sticky bottom-6 flex justify-center px-6">
      <div className="pointer-events-auto flex items-center gap-4 rounded-sm border border-border bg-card px-4 py-2 shadow-lg">
        <span className="text-base text-muted-foreground">
          <span className="font-medium">{updatesCount} </span>
          {updatesCount === 1 ? 'update' : 'updates'}
        </span>
        {hasValidationErrors && (
          <span className="flex items-center gap-1 text-danger-text text-p">
            <AlertCircle className="size-3" />
            Fix validation errors to save
          </span>
        )}
        {hasDisallowedChanges && (
          <span className="flex items-center gap-1 text-danger-text text-p">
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
          <X className="ml-1 size-4" />
        </Button>
        <Button disabled={isBlocked} onClick={onSave} className="rounded-sm">
          {isSaving ? (
            <>
              {saveButtonLabel}
              <Loader2 className="ml-1 size-4 animate-spin" />
            </>
          ) : isSwitchingChain ? (
            <>
              {saveButtonLabel}
              <Loader2 className="ml-1 size-4 animate-spin" />
            </>
          ) : (
            <>
              {saveButtonLabel}
              <Save className="ml-1 size-4" />
            </>
          )}
        </Button>
      </div>
    </div>
  )
}
