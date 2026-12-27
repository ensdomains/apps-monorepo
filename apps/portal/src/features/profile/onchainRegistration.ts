import { toDate } from '@ens-apps/indexer/bigname'
import type { NameDetail } from '@ens-apps/indexer/reads'
import { getChainContractAddress } from '@ensdomains/ensjs/chain'
import { getExpiry as getV1Expiry } from '@ensdomains/ensjs/public/v1'
import { getExpiry, getNameRegistries } from '@ensdomains/ensjs/public/v2'
import { ethRegistrarNameRegisteredEventSnippet } from '@ensdomains/ensjs-abi/v2/ethRegistrar'
import { labelRegisteredEventSnippet } from '@ensdomains/ensjs-abi/v2/userRegistry'
import { type Address, labelhash, zeroAddress } from 'viem'
import { getBlock, getLogs } from 'viem/actions'
import { readV2LogWindows } from '@/lib/v2Logs'
import { getExpiredV2Token, resolveEnsOwner } from '@/utils/ens/resolveEnsOwner'
import { isRegistrable } from '@/utils/ens/tldHelpers'
import { isContractRevert } from '@/utils/errors/isContractRevert'
import {
  chainGrace,
  expirySource,
  isNativeRegistration,
  type RegistrationBounds,
  registrationStep,
} from './registrationDecisions'

type Client = Parameters<typeof resolveEnsOwner>[0]
export type RegistrationDetail = Pick<
  NameDetail,
  'expiresAt' | 'graceEndsAt' | 'registeredAt' | 'createdAt'
>

export async function latestRegistration(
  client: Client,
  name: string,
  signal?: AbortSignal,
  bounds: RegistrationBounds = {},
  registryAddress?: Address,
) {
  if (!name.endsWith('.eth')) return null
  const address =
    registryAddress ?? (await getNameRegistries(client, { name }))[1]
  if (!address || address === zeroAddress) return null
  const label = name.split('.')[0]
  const windows = readV2LogWindows(client, signal, (range) =>
    getLogs(client, {
      ...range,
      address,
      event: labelRegisteredEventSnippet[0],
      args: { labelHash: labelhash(label) },
      strict: true,
    }),
  )
  for await (const logs of windows) {
    if (logs.isErr()) return Promise.reject(logs.error)
    for (const log of logs.value.toReversed()) {
      signal?.throwIfAborted()
      const { timestamp } = await getBlock(client, {
        blockNumber: log.blockNumber,
      })
      const step = registrationStep(timestamp, bounds)
      if (step === 'stop') return null
      if (step === 'skip') continue
      return { log, timestamp, address }
    }
  }
  return null
}

// Migration also emits LabelRegistered. Only the ETH registrar can corroborate a native grant.
const nativeRegistrationTime = async (
  client: Client,
  name: string,
  registryAddress: Address,
  signal?: AbortSignal,
) => {
  if (!isRegistrable(name)) return null
  const grant = await latestRegistration(
    client,
    name,
    signal,
    {},
    registryAddress,
  )
  if (!grant) return null
  signal?.throwIfAborted()
  const { log, timestamp } = grant
  const registrations = await getLogs(client, {
    address: getChainContractAddress({
      chain: client.chain,
      contract: 'ensEthRegistrar',
    }),
    event: ethRegistrarNameRegisteredEventSnippet,
    args: { tokenId: log.args.tokenId },
    fromBlock: log.blockNumber,
    toBlock: log.blockNumber,
    strict: true,
  })
  return isNativeRegistration(log, registrations)
    ? toDate(String(timestamp))
    : null
}

const boundedRegistrationTime = async (
  client: Client,
  name: string,
  registryAddress: Address,
  signal?: AbortSignal,
) => {
  const deadline = new AbortController()
  const scan = signal
    ? AbortSignal.any([signal, deadline.signal])
    : deadline.signal
  const timer = setTimeout(() => deadline.abort(), 1500)
  try {
    return await Promise.race([
      nativeRegistrationTime(client, name, registryAddress, scan).catch(
        () => null,
      ),
      new Promise<null>((resolve) =>
        scan.addEventListener('abort', () => resolve(null), { once: true }),
      ),
    ])
  } finally {
    clearTimeout(timer)
    deadline.abort()
  }
}

const dates = (
  expiry: bigint,
  grace: bigint,
  registeredAt: Date | null = null,
): RegistrationDetail & { unresolvableReason: null; isPartial: true } => ({
  isPartial: true,
  expiresAt: expiry === 0n ? null : toDate(String(expiry)),
  graceEndsAt: expiry === 0n ? null : toDate(String(expiry + grace)),
  registeredAt,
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
  const source = expirySource(name, owner)
  if (source.kind === 'active') {
    const { registryAddress } = source
    const [expiry, registeredAt] = await Promise.all([
      getExpiry(client, { name, registryAddress }),
      boundedRegistrationTime(client, name, registryAddress, signal),
    ])
    signal?.throwIfAborted()
    return dates(expiry, chainGrace(name), registeredAt)
  }
  if (source.kind === 'checkExpired') {
    const expired = await getExpiredV2Token(client, name).catch(
      (cause: unknown) =>
        isContractRevert(cause) ? null : Promise.reject(cause),
    )
    if (expired) return dates(expired.expiry, chainGrace(name))
  }
  signal?.throwIfAborted()
  const legacy = await getV1Expiry(client, { name })
  return legacy
    ? dates(legacy.expiry, BigInt(legacy.gracePeriod))
    : dates(0n, 0n)
}
