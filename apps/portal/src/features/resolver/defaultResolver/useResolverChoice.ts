import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { type Address, zeroAddress } from 'viem'
import { getCanSetEthAddressOnResolverQueryOptions } from '@/features/resolver/queries/getCanSetEthAddressOnResolver'
import { getResolverHasCodeQueryOptions } from '@/features/resolver/queries/getResolverHasCode'
import { getWalletResolversQueryOptions } from '@/features/resolver/queries/getWalletResolvers'
import type { DefaultResolver } from './defaultResolver'
import {
  checkResolverAddress,
  codeReadFromQuery,
  otherResolverOptions,
  type ResolverChoiceDraft,
  resolveResolverChoice,
  resolverUnderCheck,
  writeReadFromQuery,
} from './resolverChoice'

/** The state behind a resolver choice field, for the connected wallet. */
export const useResolverChoice = ({
  wallet,
  walletResolver,
  defaultResolver,
  probeName,
}: {
  readonly wallet: Address | undefined
  readonly walletResolver: Address | null
  readonly defaultResolver: DefaultResolver | null
  /** The name the chosen resolver must let the wallet set an address for; null when there is none to check. */
  readonly probeName: string | null
}) => {
  const [draft, setDraft] = useState<ResolverChoiceDraft>({ kind: 'default' })

  const walletResolvers = useQuery({
    ...getWalletResolversQueryOptions({ wallet: wallet ?? zeroAddress }),
    enabled: Boolean(wallet),
  })

  const candidate = resolverUnderCheck(draft, defaultResolver?.address ?? null)
  const codeQuery = useQuery({
    ...getResolverHasCodeQueryOptions({
      resolverAddress: candidate ?? zeroAddress,
    }),
    enabled: candidate !== null,
    // Deploys and role changes happen outside this form; read again each time the choice is used.
    staleTime: 0,
    refetchOnMount: 'always',
  })
  // Empty code answers the write dry-run with success, so it waits until code is present.
  const canProbeWrite =
    candidate !== null &&
    wallet !== undefined &&
    probeName !== null &&
    codeQuery.data === true
  const writeQuery = useQuery({
    ...getCanSetEthAddressOnResolverQueryOptions({
      resolverAddress: candidate ?? zeroAddress,
      name: probeName ?? '',
      account: wallet ?? zeroAddress,
    }),
    enabled: canProbeWrite,
    staleTime: 0,
    refetchOnMount: 'always',
  })
  const writeCheck =
    candidate === null
      ? 'pending'
      : checkResolverAddress({
          address: candidate,
          walletResolver,
          code: codeReadFromQuery(codeQuery),
          write: writeReadFromQuery(writeQuery),
        })

  const outcome = defaultResolver
    ? resolveResolverChoice({
        draft,
        defaultResolver: defaultResolver.address,
        writeCheck,
      })
    : null

  return {
    draft,
    setDraft,
    outcome,
    otherResolvers:
      defaultResolver && walletResolver
        ? otherResolverOptions(
            walletResolvers.data ?? [],
            defaultResolver.address,
            walletResolver,
          )
        : [],
    otherResolversStatus: walletResolvers.status,
  }
}
