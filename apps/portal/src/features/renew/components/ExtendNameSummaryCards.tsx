import type { RegistrationPriceResult } from '@/features/register/hooks/useRegistrationPrice'
import { getRegistrationDisplayDates } from '@/features/register/utils/registrationDuration'
import { formatPriceDisplay } from '@/features/register/utils/registrationPrice'
import { CONTRACT_SECONDS_PER_YEAR } from '@/lib/constants/duration'
import { dateToPlainDate } from '@/utils/temporal'

type ExtendNameSummaryCardsProps = {
  readonly durationSeconds: number
  readonly price: RegistrationPriceResult
  /** The name's current expiry, used to anchor the new-expiry calc. */
  readonly baseDate?: Date
}

/**
 * Extension / new-expiry / total-cost summary cards shown in the extend (renew)
 * flow. (Formerly the shared RegistrationSummaryCards — registration now uses
 * the post-success banner instead, so this is extension-only.)
 */
export const ExtendNameSummaryCards = ({
  durationSeconds,
  price,
  baseDate,
}: ExtendNameSummaryCardsProps) => {
  const {
    registrationPeriod,
    registrationDays,
    daysUntilExpiry,
    expiresFormatted,
  } = getRegistrationDisplayDates(
    durationSeconds,
    baseDate ? dateToPlainDate(baseDate) : undefined,
  )

  // Renewal only charges `base` (the renewer's `renew` — v2 ETHRegistrar or v1
  // ETHRenewerV1) — no premium.
  const totalCost = formatPriceDisplay(price.base, price.decimals)

  const roundedYears = Math.round(durationSeconds / CONTRACT_SECONDS_PER_YEAR)
  const discountText =
    roundedYears >= 2 ? `${roundedYears}+ yr discount price` : undefined

  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 sm:gap-4">
      <div className="rounded-xl border border-border bg-card p-4 text-center">
        <p className="text-p">Extension</p>
        <p className="mt-1 font-medium text-foreground text-p">
          {registrationPeriod}
        </p>
        <p className="mt-0.5 text-muted-foreground text-small">
          {registrationDays} days
        </p>
      </div>
      <div className="rounded-xl border border-border bg-card p-4 text-center">
        <p className="text-p">New expiry</p>
        <p className="mt-1 font-medium text-foreground text-p">
          {expiresFormatted}
        </p>
        <p className="mt-0.5 text-muted-foreground text-small">
          in {daysUntilExpiry} days
        </p>
      </div>
      <div className="rounded-xl border border-border bg-card p-4 text-center">
        <p className="text-p">Total cost</p>
        <p className="mt-1 font-medium text-foreground text-p">{totalCost}</p>
        {discountText ? (
          <p className="mt-0.5 text-small text-success-text">{discountText}</p>
        ) : null}
      </div>
    </div>
  )
}
