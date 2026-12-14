import { useState } from 'react'
import type { Address } from 'viem'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  type DefaultResolver,
  storedDefaultFor,
} from '@/features/resolver/defaultResolver/defaultResolver'
import { DEFAULT_RESOLVER_PROBE_NAME } from '@/features/resolver/defaultResolver/resolverChoice'
import { useDefaultResolver } from '@/features/resolver/defaultResolver/useDefaultResolver'
import { useResolverChoice } from '@/features/resolver/defaultResolver/useResolverChoice'
import { truncateAddress } from '@/utils/formatting/truncateAddress'
import { ResolverChoiceField } from './ResolverChoiceField'

const DefaultResolverForm = ({
  wallet,
  walletResolver,
  defaultResolver,
  save,
  onSaved,
}: {
  readonly wallet: Address
  readonly walletResolver: Address
  readonly defaultResolver: DefaultResolver
  readonly save: ReturnType<typeof useDefaultResolver>['save']
  readonly onSaved: () => void
}) => {
  const choice = useResolverChoice({
    wallet,
    walletResolver,
    defaultResolver,
    probeName: DEFAULT_RESOLVER_PROBE_NAME,
  })
  const [saveFailed, setSaveFailed] = useState(false)

  const ready = choice.outcome?.kind === 'ready' ? choice.outcome : null
  const selected =
    ready?.selection.kind === 'resolver' ? ready.selection.address : null

  const handleSave = () => {
    if (!selected) return
    const result = save(wallet, storedDefaultFor(selected, walletResolver))
    if (result.isErr()) {
      setSaveFailed(true)
      return
    }
    onSaved()
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-p wrap-anywhere">
        Current default: {truncateAddress(defaultResolver.address)}
        {defaultResolver.source === 'wallet' ? " (your wallet's resolver)" : ''}
      </p>
      <ResolverChoiceField
        label="Resolver for new names"
        draft={choice.draft}
        onDraftChange={(draft) => {
          setSaveFailed(false)
          choice.setDraft(draft)
        }}
        defaultResolver={defaultResolver}
        otherResolvers={choice.otherResolvers}
        otherResolversStatus={choice.otherResolversStatus}
        allowCreate={false}
        problem={
          choice.outcome?.kind === 'blocked' ? choice.outcome.problem : null
        }
      />
      {saveFailed && (
        <Alert variant="destructive">
          <AlertDescription>
            Your default resolver couldn't be saved in this browser. Your
            previous default is unchanged.
          </AlertDescription>
        </Alert>
      )}
      <DialogFooter>
        <Button type="button" onClick={handleSave} disabled={!selected}>
          Save default
        </Button>
      </DialogFooter>
    </div>
  )
}

/** Shows and changes the resolver new names get, per wallet, in this browser. */
export const DefaultResolverDialog = ({
  isOpen,
  onOpenChange,
}: {
  readonly isOpen: boolean
  readonly onOpenChange: (open: boolean) => void
}) => {
  const { wallet, walletResolver, defaultResolver, save } = useDefaultResolver()

  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent className="wrap-anywhere">
        <DialogHeader>
          <DialogTitle>Default resolver for new names</DialogTitle>
          <DialogDescription>
            Names you register get this resolver unless you pick another one,
            and every address with a role on it can edit their records. It is
            saved in this browser, for this wallet and network.
          </DialogDescription>
        </DialogHeader>
        {wallet && walletResolver && defaultResolver ? (
          <DefaultResolverForm
            // A new wallet starts from its own default, not the last one's draft.
            key={wallet}
            wallet={wallet}
            walletResolver={walletResolver}
            defaultResolver={defaultResolver}
            save={save}
            onSaved={() => onOpenChange(false)}
          />
        ) : (
          <p className="text-p">
            Connect a wallet to see and change its default resolver.
          </p>
        )}
      </DialogContent>
    </Dialog>
  )
}
