import {
  type Chain,
  type Client,
  createClient,
  custom,
  type Transport,
} from 'viem'

// A fresh client rather than `{ ...client, ccipRead: false }`: viem's `getAction` runs a bound `call` on an extended client, which keeps CCIP-Read on.
export const withoutCcipRead = <chain extends Chain | undefined>(
  client: Client<Transport, chain>,
) =>
  createClient({
    chain: client.chain,
    ccipRead: false,
    transport: custom(client, { retryCount: 0 }),
  })
