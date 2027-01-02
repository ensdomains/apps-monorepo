import { TaggedError } from '@ens-apps/utils/neverthrow'
import { fromThrowable } from 'neverthrow'
import type { Client, CreateClientErrorType, Transport } from 'viem'
import { getReadClient, sepoliaWithEns, wagmiConfig } from '../wagmi'

class WagmiClientError extends TaggedError('Wagmi/ClientError')<{
  cause: CreateClientErrorType
}> {}

export const safeGetClient = fromThrowable(
  (): Client<Transport, typeof sepoliaWithEns> => {
    if (typeof window === 'undefined') return getReadClient()
    return wagmiConfig.getClient({ chainId: sepoliaWithEns.id }) as Client<
      Transport,
      typeof sepoliaWithEns
    >
  },
  (e) => new WagmiClientError({ cause: e as CreateClientErrorType }),
)
