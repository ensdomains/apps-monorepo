import { formatUsd } from '@/utils/formatting/formatUsdCeil'

type MultiNamePricingFooterProps = {
  readonly total: number
  readonly totalDiscount: number
  readonly allLoaded: boolean
}

export const MultiNamePricingFooter = ({
  total,
  totalDiscount,
  allLoaded,
}: MultiNamePricingFooterProps) => {
  const showDiscount = allLoaded && totalDiscount > 0

  return (
    <div className="space-y-1 p-4">
      {showDiscount && (
        <div className="flex items-baseline justify-between">
          <span className="text-base text-muted-foreground">
            Total discount:
          </span>
          <span className="font-medium text-base text-success-text">
            -{formatUsd(totalDiscount)}
          </span>
        </div>
      )}
      <div className="flex items-baseline justify-between">
        <span className="font-medium text-accent-text text-h3 leading-7">
          Total:
        </span>
        <span className="font-medium text-accent-text text-h3 leading-7">
          {allLoaded ? formatUsd(total) : '—'}
        </span>
      </div>
    </div>
  )
}
