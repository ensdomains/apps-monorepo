import { TriangleAlert } from 'lucide-react'
import { useId } from 'react'
import type { Address } from 'viem'
import { EntityBadge } from '@/components/EntityBadge'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import type { OldResolverChoice } from '../helpers/oldResolver'

const isOldResolverChoice = (value: string): value is OldResolverChoice =>
  value === 'keep' || value === 'replace'

/** Asks the DNS owner what to do with a v1 resolver that is not ENS's own. */
export const OldResolverQuestion = ({
  resolver,
  choice,
  onChoiceChange,
}: {
  readonly resolver: Address
  readonly choice: OldResolverChoice | null
  readonly onChoiceChange: (choice: OldResolverChoice) => void
}) => {
  const id = useId()
  return (
    <div className="flex flex-col gap-4 rounded-xl border p-6">
      <p id={`${id}-label`} className="text-p">
        Keep or replace this name's current resolver?
      </p>
      <EntityBadge variant="contract" address={resolver} format="truncate">
        {resolver}
      </EntityBadge>
      <RadioGroup
        aria-labelledby={`${id}-label`}
        value={choice ?? ''}
        onValueChange={(value) => {
          if (isOldResolverChoice(value)) onChoiceChange(value)
        }}
        className="gap-4"
      >
        <label
          htmlFor={`${id}-keep`}
          className="flex items-start gap-3 cursor-pointer"
        >
          <RadioGroupItem id={`${id}-keep`} value="keep" className="mt-0.5" />
          <span className="text-p">
            Keep it. Choose this only if you trust this resolver.
          </span>
        </label>
        <label
          htmlFor={`${id}-replace`}
          className="flex items-start gap-3 cursor-pointer"
        >
          <RadioGroupItem
            id={`${id}-replace`}
            value="replace"
            className="mt-0.5"
          />
          <span className="text-p">
            Replace it with the ENS Public Resolver. This name will point to
            your address.
          </span>
        </label>
      </RadioGroup>
      <div
        role="note"
        className="flex items-start gap-2 rounded-sm bg-message-warning-fill p-3 text-p text-message-warning-text"
      >
        <TriangleAlert className="size-4 shrink-0 mt-0.5" strokeWidth={1.5} />
        <span>
          Subdomains can stop working if you replace it. Check them first.
        </span>
      </div>
    </div>
  )
}
