import { toDate } from '@ens-apps/indexer/bigname'
import type { NameDetail } from '@ens-apps/indexer/reads'
import {
  SECONDS_PER_DAY,
  V2_GRACE_PERIOD_DAYS,
} from '@ens-apps/utils/gracePeriod'
import { getExpiry as getV1Expiry } from '@ensdomains/ensjs/public/v1'
import { getExpiry, getNameRegistries } from '@ensdomains/ensjs/public/v2'
import { labelRegisteredEventSnippet } from '@ensdomains/ensjs-abi/v2/userRegistry'
import { labelhash, zeroAddress } from 'viem'
import { getBlock, getLogs } from 'viem/actions'
import { v2LogRanges } from '@/lib/v2Logs'
import { getExpiredV2Token, resolveEnsOwner } from '@/utils/ens/resolveEnsOwner'

type Client = Parameters<typeof resolveEnsOwner>[0]
export type RegistrationDetail = Pick<
  NameDetail,
  'expiresAt' | 'graceEndsAt' | 'registeredAt' | 'createdAt'
>

export async function latestRegistration(
  client: Client,
  name: string,
  signal?: AbortSignal,
  { from, to }: { readonly from?: number; readonly to?: number } = {},
) {
  if (!name.endsWith('.eth')) return null
  const [, address] = await getNameRegistries(client, { name })
  if (!address || address === zeroAddress) return null
  const label = name.split('.')[0]
  for await (const range of v2LogRanges(client, signal)) {
    const logs = await getLogs(client, {
      ...range,
      address,
      event: labelRegisteredEventSnippet[0],
      args: { labelHash: labelhash(label) },
      strict: true,
    })
    for (const log of logs.toReversed()) {
      signal?.throwIfAborted()
      const { timestamp } = await getBlock(client, {
        blockNumber: log.blockNumber,
      })
      if (from !== undefined && timestamp < from) return null
      if (to !== undefined && timestamp > to) continue
      return { log, timestamp, address }
    }
  }
  return null
}

const dates = (
  expiry: bigint,
  grace: bigint,
): RegistrationDetail & { unresolvableReason: null; isPartial: true } => ({
  isPartial: true,
  expiresAt: expiry === 0n ? null : toDate(String(expiry)),
  graceEndsAt: expiry === 0n ? null : toDate(String(expiry + grace)),
  // Migration also emits LabelRegistered, so the grant cannot date the original registration.
  registeredAt: null,
  createdAt: null,
  unresolvableReason: null,
})

export async function readChainDates(
  client: Client,
  name: string,
  signal?: AbortSignal,
) {
  const owner = await resolveEnsOwner(client, name)
  signal?.throwIfAborted()
  const isSecondLevel = name.endsWith('.eth') && name.split('.').length === 2
  const grace = isSecondLevel
    ? BigInt(V2_GRACE_PERIOD_DAYS * SECONDS_PER_DAY)
    : 0n
  if (owner?.protocolVersion === 'ENSv2') {
    const { registryAddress } = owner
    const expiry = await getExpiry(client, { name, registryAddress })
    return dates(expiry, grace)
  }
  if (name.endsWith('.eth') && (!isSecondLevel || !owner)) {
    const expired = await getExpiredV2Token(client, name)
    if (expired) return dates(expired.expiry, grace)
  }
  const legacy = await getV1Expiry(client, { name })
  return legacy
    ? dates(legacy.expiry, BigInt(legacy.gracePeriod))
    : dates(0n, 0n)
}
