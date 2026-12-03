export type PricingDuration = 1 | 3 | 5 | 10

interface PricingOption {
  price: number
  discount: number
  label: string
  badge?: 'best'
  total?: number
}

export type PricingOptions = Record<PricingDuration, PricingOption>
