import { ChevronDown } from 'lucide-react'
import { useState } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { NameAvatar } from '@/features/profile/components/NameAvatar'
import { cn } from '@/lib/utils'
import type { NamePricingData } from '../../hooks/useMultiNamePricing'
import { RenewalDetailRow } from './RenewalDetailRow'

type MultiNameSummaryCardProps = {
  readonly pricingData: NamePricingData
}

export const MultiNameSummaryCard = ({
  pricingData,
}: MultiNameSummaryCardProps) => {
  const [isOpen, setIsOpen] = useState(false)
  const { selectedName, isLoading, display } = pricingData

  if (isLoading || !display) {
    return <MultiNameSummaryCardSkeleton name={selectedName.name} />
  }

  const {
    registrationPeriod,
    newExpiryFormatted,
    priceLabel,
    priceValue,
    subtotal,
  } = display

  return (
    <div className="overflow-hidden border-border border-b">
      <button
        type="button"
        className="flex w-full cursor-pointer items-start gap-3 px-4 py-3 transition-colors hover:bg-muted/50"
        onClick={() => setIsOpen((v) => !v)}
        aria-expanded={isOpen}
      >
        <div className="flex-1">
          <NameAvatar
            name={selectedName.name}
            height="40px"
            width="40px"
            rounded="rounded-sm"
          />
        </div>
        <div className="flex w-full flex-col">
          <div className="flex items-center justify-between">
            <span className="flex-1 truncate text-left font-medium text-base text-foreground">
              {selectedName.name}
            </span>
            <ChevronDown
              className={cn(
                'ml-auto size-4 shrink-0 text-foreground transition-transform duration-200',
                isOpen && 'rotate-180',
              )}
            />
          </div>
          <div
            className={cn(
              'flex items-center justify-between',
              isOpen && 'hidden',
            )}
          >
            <span className="shrink-0 text-base text-muted-foreground">
              Subtotal:
            </span>
            <span className="text-base text-foreground">{subtotal}</span>
          </div>
          <div
            className={cn(
              'grid pt-1 transition-[grid-template-rows] duration-200 ease-in-out',
              isOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]',
            )}
          >
            <dl className="space-y-1 overflow-hidden">
              <RenewalDetailRow
                label="Extension:"
                labelClassName="text-small text-muted-foreground"
                value={registrationPeriod}
                valueClassName="text-foreground"
              />
              <RenewalDetailRow
                label="New expiry:"
                labelClassName="text-small text-muted-foreground"
                value={newExpiryFormatted}
                valueClassName="font-medium text-foreground"
              />
              <RenewalDetailRow
                label={priceLabel}
                labelClassName="text-small text-muted-foreground"
                value={priceValue}
                valueClassName="text-foreground"
              />
              <hr className="border-border" />
              <RenewalDetailRow
                label="Subtotal:"
                labelClassName="text-base text-muted-foreground"
                value={subtotal}
                valueClassName="text-foreground text-base"
              />
            </dl>
          </div>
        </div>
      </button>
    </div>
  )
}

type MultiNameSummaryCardSkeletonProps = {
  readonly name: string
}

export const MultiNameSummaryCardSkeleton = ({
  name,
}: MultiNameSummaryCardSkeletonProps) => (
  <div className="overflow-hidden border-border border-b">
    <div className="flex w-full items-start gap-3 px-4 py-3">
      <div className="flex-1">
        <NameAvatar
          name={name}
          height="40px"
          width="40px"
          rounded="rounded-sm"
        />
      </div>
      <div className="flex w-full flex-col">
        <div className="flex items-center justify-between">
          <span className="flex-1 truncate text-left font-medium text-base text-foreground">
            {name}
          </span>
          <ChevronDown className="ml-auto size-4 shrink-0 text-foreground" />
        </div>
        <div className="flex items-center justify-between">
          <span className="shrink-0 text-base text-muted-foreground">
            Subtotal:
          </span>
          <Skeleton className="h-5 w-20" />
        </div>
      </div>
    </div>
  </div>
)
