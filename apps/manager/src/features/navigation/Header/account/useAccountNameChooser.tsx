import { useLingui } from '@lingui/react/macro'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ChoosePrimaryNameDialog } from '@/features/dashboard/components/ChoosePrimaryNameDialog'

type Chooser =
  | { readonly status: 'idle' }
  | {
      readonly status: 'open' | 'closed'
      readonly Dialog: typeof ChoosePrimaryNameDialog
    }

export const useAccountNameChooser = () => {
  const { t } = useLingui()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const pending = useRef<symbol | null>(null)
  const [open, setOpen] = useState(false)
  const [chooser, setChooser] = useState<Chooser>({ status: 'idle' })

  const onOpenChange = (next: boolean) => {
    if (next) pending.current = null
    setOpen(next)
  }

  const onChoosePrimaryName = () => {
    setOpen(false)
    const request = Symbol()
    pending.current = request
    // Let the menu release focus before opening the dialog. Reopening the
    // menu supersedes this request, even if the download finishes later.
    requestAnimationFrame(async () => {
      if (pending.current !== request) return
      try {
        const { ChoosePrimaryNameDialog: Dialog } = await import(
          '@/features/dashboard/components/ChoosePrimaryNameDialog'
        )
        if (pending.current === request) setChooser({ status: 'open', Dialog })
      } catch {
        if (pending.current === request && triggerRef.current) {
          toast.error(t`Something went wrong. Refresh and try again.`)
          triggerRef.current.focus()
        }
      }
    })
  }

  // Keep the dialog mounted after close for its exit animation and autofocus.
  const dialog =
    chooser.status === 'idle' ? null : (
      <chooser.Dialog
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          triggerRef.current?.focus()
        }}
        onOpenChange={(next) =>
          setChooser({ ...chooser, status: next ? 'open' : 'closed' })
        }
        open={chooser.status === 'open'}
      />
    )

  return { triggerRef, open, onOpenChange, onChoosePrimaryName, dialog }
}
