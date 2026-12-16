import { useState } from 'react'
import type { Address } from 'viem'
import { Button } from '@/components/ui/button'
import type { TokenWithPriceAndBalance } from '../utils/tokenData'
import { PaymentTokenPicker } from './PaymentTokenPicker'

type PaymentTokenSectionProps = {
  readonly name: string
  readonly duration: number
  readonly onConfirm: (selectedToken: Address, tokenPrice: bigint) => void
  readonly onConnectWallet?: () => void
  readonly isConnected: boolean
  readonly isRegistering?: boolean
  /**
   * Reopens the modal of a registration already under way. Given whenever one
   * exists: after a reload no token is selected here, so Start alone would
   * leave a closed modal with no way back.
   */
  readonly onViewProgress?: () => void
}

export const PaymentTokenSection = ({
  name,
  duration,
  onConfirm,
  onConnectWallet,
  isConnected,
  isRegistering = false,
  onViewProgress,
}: PaymentTokenSectionProps) => {
  const [selectedTokenData, setSelectedTokenData] =
    useState<TokenWithPriceAndBalance | null>(null)

  if (!isConnected) {
    return (
      <Button
        className="mx-auto w-full max-w-xs"
        onClick={onConnectWallet}
        disabled={typeof onConnectWallet !== 'function'}
        type="button"
      >
        {typeof onConnectWallet === 'function'
          ? 'Connect to register'
          : 'Wallet not connected'}
      </Button>
    )
  }

  const handleBuyName = () => {
    if (selectedTokenData) {
      onConfirm(selectedTokenData.address, selectedTokenData.price.total)
    }
  }

  return (
    <section
      className="space-y-4 rounded-xl border border-border p-6"
      aria-labelledby="payment-heading"
    >
      <PaymentTokenPicker
        name={name}
        duration={duration}
        isSubmitting={isRegistering}
        onSelectionChange={setSelectedTokenData}
      />
      {!isRegistering && (
        <Button
          className="w-full"
          onClick={handleBuyName}
          disabled={!selectedTokenData}
          variant="default"
        >
          Start
        </Button>
      )}
      {onViewProgress && (
        <Button
          className="w-full"
          onClick={onViewProgress}
          variant={isRegistering ? 'default' : 'outline'}
        >
          View registration progress
        </Button>
      )}
    </section>
  )
}
