import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { type Address, zeroAddress } from 'viem'
import { getCanWriteRecordsOnResolverQueryOptions } from '@/features/resolver/queries/getCanWriteRecordsOnResolver'
import { getWalletResolversQueryOptions } from '@/features/resolver/queries/getWalletResolvers'
import type { DefaultResolver } from './defaultResolver'
import {
  otherResolverOptions,
  pastedResolverAddress,
  type ResolverChoiceDraft,
  resolveResolverChoice,
  toPastedResolverCheck,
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
  /** The name a pasted resolver must let the wallet write records for. */
  readonly probeName: string
}) => {
  const [draft, setDraft] = useState<ResolverChoiceDraft>({ kind: 'default' })

  const walletResolvers = useQuery({
    ...getWalletResolversQueryOptions({ wallet: wallet ?? zeroAddress }),
    enabled: Boolean(wallet),
  })

  const pasted =
    draft.kind === 'paste' ? pastedResolverAddress(draft.input) : null
  const pastedWrite = useQuery({
    ...getCanWriteRecordsOnResolverQueryOptions({
      resolverAddress: pasted ?? zeroAddress,
      name: probeName,
      account: wallet ?? zeroAddress,
    }),
    enabled: Boolean(pasted && wallet),
  })

  const outcome = defaultResolver
    ? resolveResolverChoice({
        draft,
        defaultResolver: defaultResolver.address,
        pastedCheck: toPastedResolverCheck(pastedWrite),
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
