// Types send nothing.
import type { setRecords } from '@ensdomains/ensjs/wallet/v2'
import type * as ensWallet from '@ensdomains/ensjs/wallet/v1'

export type SetRecords = typeof setRecords
export type SetFuses = typeof ensWallet.setFuses
