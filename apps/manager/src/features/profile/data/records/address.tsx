import { getAddressRecordIcon } from '@ens-apps/record-catalog/addressIcons'
import { getAddressMetadata } from './addressMetadata'

export const getAddressPresentation = (coinType: number) => ({
  ...getAddressMetadata(coinType),
  icon: getAddressRecordIcon(coinType),
})
