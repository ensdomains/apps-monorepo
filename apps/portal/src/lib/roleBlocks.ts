import { IndexerReadError } from '@ens-apps/indexer/reads'
import { eacRolesChangedEventSnippet } from '@ensdomains/ensjs-abi/v2/enhancedAccessControl'
import { ResultAsync } from 'neverthrow'
import type { Address } from 'viem'
import { getLogs } from 'viem/actions'
import { getAction } from 'viem/utils'
import { ROLES_FROM_BLOCK } from '@/lib/roles/rolesFromBlock'
import { safeGetClient } from '@/lib/wagmi/helpers'

const unavailable = (cause: unknown) =>
  new IndexerReadError({
    kind: 'unavailable',
    message: 'Cannot read role changes',
    cause,
  })

// The indexed account topic also finds revocations after the last current grant is gone.
export const readRoleBlocks = (account: Address) =>
  safeGetClient()
    .mapErr(unavailable)
    .asyncAndThen((client) =>
      ResultAsync.fromPromise(
        getAction(
          client,
          getLogs,
          'getLogs',
        )({
          event: eacRolesChangedEventSnippet[0],
          args: { account },
          fromBlock: ROLES_FROM_BLOCK,
          toBlock: 'latest',
          strict: true,
        }),
        unavailable,
      ).map((logs) => logs.map(({ blockNumber }) => blockNumber)),
    )
