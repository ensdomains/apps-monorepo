import type { Address } from 'viem'

/** Whether a role holder is an ENS App smart account, as far as the factory read says. */
export type SmartAccountStatus =
  | 'smart-account'
  | 'not-smart-account'
  /** The read is still in flight: nothing is known yet, so nothing is claimed. */
  | 'checking'
  /** The read failed, so the account may or may not be one. */
  | 'unknown'

/** The HCA factory's owner read: an owner means a smart account, null means none. */
export const toSmartAccountStatus = (read: {
  readonly isSuccess: boolean
  readonly isError: boolean
  readonly data: Address | null | undefined
}): SmartAccountStatus => {
  if (read.isError) return 'unknown'
  if (!read.isSuccess || read.data === undefined) return 'checking'
  return read.data === null ? 'not-smart-account' : 'smart-account'
}
