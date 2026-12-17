import {
  L2BridgeEscrowReadError,
  readL2BridgeEscrowState,
} from '@ens-apps/smart-account'
import type { ReadL2BridgeEscrow } from '@ens-apps/transaction-manager/machines/registration/registration.hca.actors'
import { errAsync } from 'neverthrow'
import type { L2Source } from '@/l2Sources'

/** Reads a bridge's escrow over the read client of the L2 it was paid from. */
export const buildL2BridgeEscrowReader =
  (sources: readonly L2Source[]): ReadL2BridgeEscrow =>
  (escrow) => {
    const source = sources.find(({ chain }) => chain.id === escrow.chainId)
    return source
      ? readL2BridgeEscrowState(source.client, escrow)
      : errAsync(
          new L2BridgeEscrowReadError({
            message: 'Cannot check the earlier L2 payment.',
            cause: undefined,
          }),
        )
  }
