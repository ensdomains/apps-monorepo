import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useSelector } from '@xstate/react'
import { useEffect } from 'react'
import { useGlobalBackButton } from '@/components/GlobalBackButton'
import { AddressLikeNameNotice } from '@/features/profile/components/view/AddressLikeNameNotice'
import { getRegistrationV2AvailabilityQueryOptions } from '../../data/queries/availability.query'
import { useRegistrationV2Context } from '../../state/registrationUi.context'
import { DurationSelector } from './components/DurationSelector'
import { PaymentCard } from './components/PaymentCard'
import { PriceCooldownBannerSection } from './components/PriceCooldownBanner'
import { PricingDomainHeader } from './components/PricingDomainHeader'
import { PricingSummaryCard } from './components/PricingSummaryCard'
import { ResumeConnectWalletBanner } from './components/ResumeConnectWalletBanner'
import { TokenPickerDialog } from './components/TokenPickerDialog'

const AVAILABILITY_REFETCH_INTERVAL_MS = 60_000

const useAvailabilityGuard = () => {
  const navigate = useNavigate()
  const { label } = useRegistrationV2Context()
  const availabilityQuery = useQuery({
    ...getRegistrationV2AvailabilityQueryOptions(`${label}.eth`),
    refetchOnWindowFocus: true,
    refetchInterval: AVAILABILITY_REFETCH_INTERVAL_MS,
  })

  useEffect(() => {
    if (availabilityQuery.data?.isAvailable !== false) {
      return
    }

    navigate({
      replace: true,
      to: '/$name',
      params: { name: `${label}.eth` },
    })
  }, [availabilityQuery.data?.isAvailable, label, navigate])
}

export const PricingStep = () => {
  const { label, uiActor } = useRegistrationV2Context()
  const isApproving = useSelector(uiActor, (state) =>
    state.matches({ pricing: 'approving' }),
  )
  useAvailabilityGuard()
  useGlobalBackButton({ isVisible: !isApproving })

  return (
    <div className="mx-auto mt-12 mb-4 w-full-[32px] max-w-6xl space-y-6.5">
      <PriceCooldownBannerSection />
      <PricingDomainHeader label={label} />
      <AddressLikeNameNotice name={`${label}.eth`} />
      <ResumeConnectWalletBanner />

      <div className="grid grid-cols-1 gap-1.5 md:gap-2 lg:grid-cols-[2fr_420px] lg:items-stretch">
        <DurationSelector />

        <div className="flex flex-col gap-1.5 md:gap-2">
          <PricingSummaryCard />
          <PaymentCard />
        </div>
      </div>
      <TokenPickerDialog />
    </div>
  )
}
