import { ChevronDown } from 'lucide-react'
import { useId } from 'react'
import { match } from 'ts-pattern'
import type { Address } from 'viem'
import { Input } from '@/components/ui/input'
import type { DefaultResolver } from '@/features/resolver/defaultResolver/defaultResolver'
import type {
  ResolverChoiceDraft,
  ResolverChoiceProblem,
} from '@/features/resolver/defaultResolver/resolverChoice'
import { truncateAddress } from '@/utils/formatting/truncateAddress'

const PROBLEM_TEXT: Record<ResolverChoiceProblem, string> = {
  'invalid-address':
    'Enter a full resolver address: 0x followed by 40 characters.',
  checking: 'Checking whether your wallet can edit records on this resolver...',
  'not-writable':
    "Your wallet can't edit records on this resolver, so new names can't use it.",
  'check-failed':
    "We couldn't check this resolver. Try again, or pick another one.",
}

const CREATE = 'create'
const DEFAULT = 'default'
const PASTE = 'paste'
const EXISTING_PREFIX = 'existing:'

const draftToValue = (draft: ResolverChoiceDraft): string =>
  match(draft)
    .with({ kind: 'default' }, () => DEFAULT)
    .with({ kind: 'create' }, () => CREATE)
    .with({ kind: 'paste' }, () => PASTE)
    .with({ kind: 'existing' }, ({ address }) => `${EXISTING_PREFIX}${address}`)
    .exhaustive()

const valueToDraft = (
  value: string,
  otherResolvers: readonly Address[],
): ResolverChoiceDraft =>
  match(value)
    .returnType<ResolverChoiceDraft>()
    .with(CREATE, () => ({ kind: 'create' }))
    .with(PASTE, () => ({ kind: 'paste', input: '' }))
    .otherwise(() => {
      const existing = otherResolvers.find(
        (address) => `${EXISTING_PREFIX}${address}` === value,
      )
      return existing
        ? { kind: 'existing', address: existing }
        : { kind: 'default' }
    })

type ResolverChoiceFieldProps = {
  readonly label: string
  readonly draft: ResolverChoiceDraft
  readonly onDraftChange: (draft: ResolverChoiceDraft) => void
  readonly defaultResolver: DefaultResolver
  readonly otherResolvers: readonly Address[]
  readonly otherResolversStatus: 'pending' | 'error' | 'success'
  readonly allowCreate: boolean
  readonly problem: ResolverChoiceProblem | null
  readonly disabled?: boolean
}

/** Pick the default, another of the wallet's resolvers, a new one, or a pasted address. */
export const ResolverChoiceField = ({
  label,
  draft,
  onDraftChange,
  defaultResolver,
  otherResolvers,
  otherResolversStatus,
  allowCreate,
  problem,
  disabled = false,
}: ResolverChoiceFieldProps) => {
  const selectId = useId()
  const pasteId = useId()
  const problemId = useId()

  return (
    <div className="flex flex-col gap-2 min-w-0">
      <label htmlFor={selectId} className="text-sm font-medium">
        {label}
      </label>
      <div className="relative">
        {/* ring-[3px] is the focus ring of the shared Input and Button, so the select matches them. */}
        <select
          id={selectId}
          value={draftToValue(draft)}
          onChange={(event) =>
            onDraftChange(valueToDraft(event.target.value, otherResolvers))
          }
          disabled={disabled}
          aria-describedby={problem ? problemId : undefined}
          className="h-9 w-full appearance-none truncate rounded-sm border border-input bg-background px-3 pr-8 shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
        >
          <option value={DEFAULT}>
            {defaultResolver.source === 'saved'
              ? 'Your default resolver'
              : 'Your resolver'}{' '}
            ({truncateAddress(defaultResolver.address)})
          </option>
          {otherResolvers.map((address) => (
            <option key={address} value={`${EXISTING_PREFIX}${address}`}>
              Your resolver {truncateAddress(address)}
            </option>
          ))}
          {otherResolversStatus === 'pending' && (
            <option disabled>Loading your other resolvers...</option>
          )}
          {otherResolversStatus === 'error' && (
            <option disabled>Couldn't load your other resolvers</option>
          )}
          {allowCreate && <option value={CREATE}>Create a new resolver</option>}
          <option value={PASTE}>Another resolver address</option>
        </select>
        <ChevronDown className="pointer-events-none absolute right-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      </div>
      {draft.kind === 'create' && (
        <p className="text-sm text-muted-foreground">
          A resolver only you hold permissions on is deployed with this
          registration, at the cost of one more transaction.
        </p>
      )}
      {draft.kind === 'paste' && (
        <div className="flex flex-col gap-1">
          <label htmlFor={pasteId} className="text-sm">
            Resolver address
          </label>
          <Input
            id={pasteId}
            value={draft.input}
            placeholder="0x..."
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            aria-invalid={
              problem === 'invalid-address' || problem === 'not-writable'
            }
            aria-describedby={problem ? problemId : undefined}
            onChange={(event) =>
              onDraftChange({ kind: 'paste', input: event.target.value })
            }
          />
        </div>
      )}
      {problem && (
        <p
          id={problemId}
          role={problem === 'checking' ? 'status' : 'alert'}
          className="text-sm text-muted-foreground wrap-anywhere"
        >
          {PROBLEM_TEXT[problem]}
        </p>
      )}
    </div>
  )
}
