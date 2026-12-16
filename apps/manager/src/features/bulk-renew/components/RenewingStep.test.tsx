import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { render } from '@/utils/test-utils'
import { RenewingStep } from './RenewingStep'

const renderStep = (isAwaitingWallet?: boolean) =>
  render(
    <Dialog open>
      <DialogContent>
        <RenewingStep
          isAwaitingWallet={isAwaitingWallet}
          rows={[]}
          statuses={{}}
          total={undefined}
        />
      </DialogContent>
    </Dialog>,
  )

describe('RenewingStep', () => {
  it('tells the user to switch to their wallet while it holds the renewal signature', () => {
    renderStep(true)

    expect(
      screen.getByRole('button', {
        name: 'Switch over to your wallet to confirm',
      }),
    ).toBeInTheDocument()
  })

  it('keeps "Renewing names" while nothing waits in the wallet', () => {
    renderStep()

    expect(
      screen.getByRole('button', { name: 'Renewing names' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('Switch over to your wallet to confirm'),
    ).not.toBeInTheDocument()
  })
})
