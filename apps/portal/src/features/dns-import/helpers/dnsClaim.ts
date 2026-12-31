import { isKnownPublicResolver } from '@ens-apps/migration'
import type { SupportedL1ChainId } from '@ensdomains/ensjs/chain'
import {
  claimDnsNameWriteParameters,
  type GetDnsImportDataReturnType,
} from '@ensdomains/ensjs/dns'
import {
  type Address,
  BaseError,
  type Chain,
  ContractFunctionRevertedError,
  createClient,
  http,
  isAddress,
  isAddressEqual,
  zeroAddress,
} from 'viem'
import type { ResolvedEnsOwner } from '@/utils/ens/resolveEnsOwner'

export const isUsableResolver = (value: string): value is Address =>
  isAddress(value) && !isAddressEqual(value, zeroAddress)

/**
 * An ENSv1 import does not stop an ENSv2 import. The v2 registrar accepts a
 * name that v1 already holds.
 */
export const isAlreadyImported = (
  owner: ResolvedEnsOwner | undefined,
  hasV2Registrar: boolean,
): boolean => !!owner && (!hasV2Registrar || owner.protocolVersion === 'ENSv2')

/**
 * The registrar's default resolver reads the v1 records first, so the v1
 * manager must match the DNS owner before the claim. A custom resolver does
 * not read v1.
 */
export const needsManagerSync = ({
  v1Owner,
  dnsOwner,
  customResolver,
}: {
  readonly v1Owner: Address | null
  readonly dnsOwner: Address
  readonly customResolver: Address | null
}): boolean =>
  !customResolver && !!v1Owner && !isAddressEqual(v1Owner, dnsOwner)

/**
 * Whether the name uses its own v1 resolver, not an ENS PublicResolver or the
 * registrar's default. The DNS owner then chooses to keep or replace it.
 */
export const isOwnResolver = ({
  resolver,
  defaultResolver,
  chainId,
}: {
  readonly resolver: Address
  readonly defaultResolver: Address
  readonly chainId: SupportedL1ChainId
}): boolean =>
  !isAddressEqual(resolver, zeroAddress) &&
  !isAddressEqual(resolver, defaultResolver) &&
  !isKnownPublicResolver(resolver, chainId)

type BuildDnsClaimParams = {
  readonly chain: Chain
  readonly registrarAddress: Address
  readonly name: string
  readonly dnsImportData: GetDnsImportDataReturnType
  readonly from: Address
  readonly resolverAddress: Address
}

/** The `claim` call. No subregistry, so any sender can import with the default resolver. */
export const buildDnsClaim = ({
  chain,
  from,
  registrarAddress,
  name,
  dnsImportData,
  resolverAddress,
}: BuildDnsClaimParams) =>
  claimDnsNameWriteParameters(
    // Only carries the chain and the account. It sends nothing.
    createClient({ account: from, chain, transport: http() }),
    { registrarAddress, name, dnsImportData, resolverAddress },
  )

const CLAIM_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  StaleProof:
    'ENS needs a newer signature from your DNS provider. Wait for it to sign the record again, then retry.',
  PermissionDenied:
    'Only the wallet in the _ens record can choose a different resolver. Connect that wallet.',
  UnsupportedName: "ENS can't import this domain.",
  NoOwnerRecordFound:
    'The _ens record has no valid Ethereum address. Fix it at your DNS provider, then try again.',
  MissingRegistry: "ENS doesn't support this domain ending yet.",
}

const UNKNOWN_CLAIM_ERROR =
  'Something went wrong while checking this import. Try again.'

/** What the registrar objected to, in plain words. */
export const getDnsClaimErrorMessage = (error: unknown): string => {
  const revert =
    error instanceof BaseError
      ? error.walk((cause) => cause instanceof ContractFunctionRevertedError)
      : null
  const errorName =
    revert instanceof ContractFunctionRevertedError
      ? revert.data?.errorName
      : undefined
  return (errorName && CLAIM_ERROR_MESSAGES[errorName]) || UNKNOWN_CLAIM_ERROR
}
