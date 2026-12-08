import arbitrumIcon from '@ens-apps/record-catalog/address-assets/arb1-icon.svg?no-inline'
import baseIcon from '@ens-apps/record-catalog/address-assets/base-icon.svg?no-inline'
import optimismIcon from '@ens-apps/record-catalog/address-assets/op-icon.svg?no-inline'
import { Trans, useLingui } from '@lingui/react/macro'
import { match, P } from 'ts-pattern'
import {
  arbitrum,
  arbitrumSepolia,
  base,
  baseSepolia,
  optimism,
  optimismSepolia,
} from 'viem/chains'
import { USDCIcon } from '@/components/atoms/StableCoinsIcons'
import { decimalBigintToNumber } from '@/utils/formatting/decimalBigintToNumber'
import { formatUsd } from '@/utils/formatting/formatUsdCeil'
import { isL2Empty, type L2PaymentRow } from '../hooks/useL2Payment'
import { getWalletShortfall } from '../lib/paymentReceiptFigures'
import { PaymentMethodIcon } from './PaymentMethodIcon'
import { PaymentMethodRow } from './PaymentMethodRow'

const USDC_DECIMALS = 6

const NETWORK_BADGES: Readonly<Record<number, string | undefined>> = {
  [base.id]: baseIcon,
  [arbitrum.id]: arbitrumIcon,
  [optimism.id]: optimismIcon,
  [baseSepolia.id]: baseIcon,
  [arbitrumSepolia.id]: arbitrumIcon,
  [optimismSepolia.id]: optimismIcon,
}

// A balance just over what the HCA is sent can still fall short of the fee.
const isShortOfQuote = ({ option, amountInRaw }: L2PaymentRow) =>
  amountInRaw !== undefined &&
  option.balanceRaw !== null &&
  option.balanceRaw < amountInRaw

export const isL2ShortOfFunds = (row: L2PaymentRow) =>
  row.option.status === 'insufficient' || isShortOfQuote(row) || isL2Empty(row)

/** The highest quoted L2 charge, standing in for chains that cannot be quoted. */
export const getEstimatedL2AmountIn = (rows: readonly L2PaymentRow[]) =>
  rows.reduce<bigint | undefined>(
    (max, { amountInRaw }) =>
      amountInRaw !== undefined && (max === undefined || amountInRaw > max)
        ? amountInRaw
        : max,
    undefined,
  )

export const getL2SelectionMessage = (
  row: L2PaymentRow,
  required: number | undefined,
  estimatedAmountInRaw: bigint | undefined,
  /** Registration names the token, as its design does, rather than the amount missing. */
  isTokenNamed = false,
) => {
  const chainName = row.option.source.chain.name
  const balance =
    row.option.balanceRaw === null
      ? undefined
      : decimalBigintToNumber(row.option.balanceRaw, USDC_DECIMALS)
  const quoted =
    row.amountInRaw === undefined
      ? undefined
      : decimalBigintToNumber(row.amountInRaw, USDC_DECIMALS)
  const estimated =
    estimatedAmountInRaw === undefined
      ? undefined
      : decimalBigintToNumber(estimatedAmountInRaw, USDC_DECIMALS)
  const shortfall = getWalletShortfall(quoted ?? estimated ?? required, balance)

  return match({
    status: row.option.status,
    isShort: isL2ShortOfFunds(row),
    hasQuoteFailed: row.hasQuoteFailed,
    isShortOfGas: row.isShortOfGas,
    shortfall,
    isQuoted: quoted !== undefined,
    isEstimated: estimated !== undefined,
    isTokenNamed,
  })
    .with({ status: 'unavailable' }, () => (
      <Trans>Couldn't read your balance on {chainName}.</Trans>
    ))
    .with({ isShort: true, isTokenNamed: true }, () => (
      <Trans>You do not have enough USDC for this transaction.</Trans>
    ))
    .with({ isShort: true, shortfall: P.number, isQuoted: true }, (m) => (
      <Trans>
        {formatUsd(m.shortfall)} more needed on {chainName}.
      </Trans>
    ))
    .with({ isShort: true, shortfall: P.number, isEstimated: true }, (m) => (
      <Trans>
        About {formatUsd(m.shortfall)} more needed on {chainName}.
      </Trans>
    ))
    .with({ isShort: true, shortfall: P.number }, (m) => (
      <Trans>
        At least {formatUsd(m.shortfall)} more needed on {chainName}.
      </Trans>
    ))
    .with({ isShort: true }, () => (
      <Trans>Not enough USDC on {chainName}.</Trans>
    ))
    .with({ isShortOfGas: true }, () => (
      <Trans>
        Paying from {chainName} the first time needs a little ETH there to
        approve USDC.
      </Trans>
    ))
    .with({ hasQuoteFailed: true }, () => (
      <Trans>Paying from {chainName} isn't available right now.</Trans>
    ))
    .otherwise(() => undefined)
}

/** A payment row that pays the registration with the wallet's USDC on an L2. */
export const L2SourceListItem = ({
  row,
  networkFee,
  isSelected,
  onSelect,
}: {
  readonly row: L2PaymentRow
  /** What the registration costs on top of the name, paid from here, once quoted. */
  readonly networkFee: number | undefined
  readonly isSelected: boolean
  readonly onSelect: () => void
}) => {
  const { t } = useLingui()
  const { option } = row
  const chainName = option.source.chain.name
  const badge = NETWORK_BADGES[option.source.chain.id]

  return (
    <PaymentMethodRow
      amount={
        option.balanceRaw === null
          ? '—'
          : formatUsd(decimalBigintToNumber(option.balanceRaw, USDC_DECIMALS))
      }
      amountLabel={<Trans>available</Trans>}
      fee={<Trans>Est. fee: {formatUsd(networkFee ?? Number.NaN)}</Trans>}
      icon={
        <PaymentMethodIcon
          icon={<USDCIcon className="size-full" />}
          networkBadge={
            badge ? <img alt="" className="size-full" src={badge} /> : undefined
          }
        />
      }
      isAvailable
      // Selectable while quoting; the action waits for the quote.
      isFeeLoading={row.isQuoteLoading}
      isSelected={isSelected}
      name="USDC"
      onSelect={onSelect}
      selectLabel={t`Select USDC on ${chainName}`}
      warning={
        row.isShortOfGas ? (
          <Trans>Not enough ETH for approval</Trans>
        ) : undefined
      }
    />
  )
}
