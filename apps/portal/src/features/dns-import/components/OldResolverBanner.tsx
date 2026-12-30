import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import type { Address } from 'viem'
import { Button } from '@/components/ui/button'
import { TransactionModal } from '@/features/transaction-manager/components/TransactionModal'
import {
  isResolverKept,
  keepResolver,
  type OldResolverChoice,
} from '../helpers/oldResolver'
import { useDnsImportTransactions } from '../hooks/useDnsImportTransactions'
import { getOldV1ResolverQueryOptions } from '../queries/getOldV1Resolver'
import { OldResolverQuestion } from './OldResolverQuestion'

type OldResolverBannerProps = {
  readonly name: string
  readonly owner: Address
  readonly registrarAddress: Address
}

const OldResolverAnswer = ({
  name,
  resolver,
  onKeep,
}: {
  readonly name: string
  readonly resolver: Address
  readonly onKeep: () => void
}) => {
  const [choice, setChoice] = useState<OldResolverChoice | null>(null)
  // The name is in v2 already, so a replacement is a v1 import and no more.
  const { transactions, startImport, isStarted, isReady, isProofError } =
    useDnsImportTransactions({
      name,
      registrarV2: null,
      mode: 'claim',
      customResolver: null,
      enabled: choice === 'replace',
    })
  return (
    <div className="flex flex-col gap-3">
      <OldResolverQuestion
        resolver={resolver}
        choice={choice}
        onChoiceChange={setChoice}
      />
      {isProofError && (
        <p className="text-p text-message-danger-text">
          Could not prepare the DNSSEC proof for this import.
        </p>
      )}
      <Button
        className="self-start"
        disabled={!choice || (choice === 'replace' && !isReady)}
        onClick={choice === 'keep' ? onKeep : startImport}
      >
        Continue
      </Button>
      <TransactionModal transactions={isStarted ? transactions : []} />
    </div>
  )
}

/**
 * The question of the import page, for a DNS owner whose name someone else
 * imported. Only the DNS owner can answer it.
 */
export const OldResolverBanner = ({
  name,
  owner,
  registrarAddress,
}: OldResolverBannerProps) => {
  const { data: resolver } = useQuery(
    getOldV1ResolverQueryOptions({ name, owner, registrarAddress }),
  )
  const [keptResolver, setKeptResolver] = useState<Address | null>(null)

  if (!resolver || keptResolver === resolver || isResolverKept(name, resolver))
    return null
  return (
    <OldResolverAnswer
      name={name}
      resolver={resolver}
      onKeep={() => {
        keepResolver(name, resolver)
        setKeptResolver(resolver)
      }}
    />
  )
}
