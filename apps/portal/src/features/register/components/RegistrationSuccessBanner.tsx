import { CircleCheck } from 'lucide-react'
import { Alert } from '@/components/ui/alert'
import { getRegistrationDisplayDates } from '@/features/register/utils/registrationDuration'

type RegistrationSuccessBannerProps = {
  readonly name: string
  readonly durationSeconds: number
  readonly paid: string
}

export const RegistrationSuccessBanner = ({
  name,
  durationSeconds,
  paid,
}: RegistrationSuccessBannerProps) => (
  <Alert
    variant="success"
    className="flex flex-wrap items-center justify-between gap-3"
  >
    <div className="flex items-start gap-3">
      <CircleCheck className="mt-1.5 size-6 shrink-0" />
      <div>
        <p className="font-normal font-serif text-3xl leading-none tracking-[-0.02em]">
          Congratulations!
        </p>
        <p className="text-p">You are the owner of {name}</p>
      </div>
    </div>
    <div className="flex items-center gap-8 text-right">
      <div>
        <p className="text-h3">
          {getRegistrationDisplayDates(durationSeconds).registrationPeriod}
        </p>
        <p className="text-p">Registration</p>
      </div>
      <div>
        <p className="text-h3">{paid}</p>
        <p className="text-p">Paid</p>
      </div>
    </div>
  </Alert>
)
