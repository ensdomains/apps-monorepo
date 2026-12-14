import type { Address } from 'viem'

/** Whether a role holder is an ENS App smart account, as far as the factory read says. */
export type SmartAccountStatus =
  | 'smart-account'
  | 'not-smart-account'
  | 'unknown'

/** The HCA factory's owner read: an owner means a smart account, null means none, anything else is unknown. */
export const toSmartAccountStatus = (read: {
  readonly isSuccess: boolean
  readonly data: Address | null | undefined
}): SmartAccountStatus => {
  if (!read.isSuccess || read.data === undefined) return 'unknown'
  return read.data === null ? 'not-smart-account' : 'smart-account'
}
