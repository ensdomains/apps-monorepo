import { TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'

type ExtendNameDisclaimerProps = {
  readonly onContinue: () => void
}

export const ExtendNameDisclaimer = ({
  onContinue,
}: ExtendNameDisclaimerProps) => {
  return (
    <div className="flex flex-col items-center justify-center gap-6">
      <TriangleAlert className="size-6" />
      <p className="text-center text-p">
        Extending a name does not change the owner. Extending a name you do not
        own will not give you ownership of it.
      </p>
      <Button variant="default" className="w-full" onClick={onContinue}>
        I Understand
      </Button>
    </div>
  )
}
