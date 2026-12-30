import { renewName } from '@ensdomains/ensjs/wallet' // expect: no-ensjs-wallet-sends
import {
  setFuses, // expect: no-ensjs-wallet-sends
  setRecords as setRecordsV1, // expect: no-ensjs-wallet-sends
} from '@ensdomains/ensjs/wallet/v1'
import {
  setRecords, // expect: no-ensjs-wallet-sends
  setRecordsWriteParameters,
  type setResolver,
  UNLINKED_RECORD_ID,
} from '@ensdomains/ensjs/wallet/v2'
import * as ensWallet from '@ensdomains/ensjs/wallet/v2'
import * as publicActions from '@ensdomains/ensjs/public'

declare const client: never

export const sent = [renewName, setFuses, setRecordsV1, setRecords]
export const write = () => ensWallet.setRecords(client, { name: 'a.eth' }) // expect: no-ensjs-wallet-sends
export const built = () => ensWallet.setRecordsWriteParameters(client, { name: 'a.eth' })
export const unlinked = [ensWallet.UNLINKED_RECORD_ID, UNLINKED_RECORD_ID, setRecordsWriteParameters]
export const read = () => publicActions.getRecords(client, { name: 'a.eth' })
export type Resolver = typeof setResolver
