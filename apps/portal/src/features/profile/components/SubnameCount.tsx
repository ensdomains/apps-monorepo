import { useQuery } from '@tanstack/react-query'
import { AlertCircleIcon } from 'lucide-react'
import { type Address, zeroAddress } from 'viem'
import { GraphIcon } from '@/assets/icons'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import {
  DataBlockCard,
  DataBlockCardError,
} from '@/features/dashboard/components'
import { getNameRegistriesQueryOptions } from '@/features/registry/hooks/useNameRegistryDiscovery'
import { getRegistryInfoQueryOptions } from '@/features/registry/hooks/useRegistry'
import { isSharedRegistry } from '@/features/registry/utils/sharedRegistry'
import type { ProtocolVersion } from '@/utils/types'
import { getSubnamesCountQueryOptions } from '../hooks/useSubnames'

const SubnameCountError = () => (
  <DataBlockCardError
    icon={AlertCircleIcon}
    message="Failed to load subnames"
  />
)

const SubnameCountCard = ({
  name,
  count,
}: {
  readonly name: string
  readonly count: number | undefined
}) => (
  <DataBlockCard
    to="/$name/subnames"
    params={{ name }}
    icon={GraphIcon}
    label="Subnames"
    value={count ?? 'Unknown'}
  />
)

// bigname totals the subnames it files under the name.
const NameSubnameCount = ({
  name,
  protocolVersion,
}: {
  readonly name: string
  readonly protocolVersion: ProtocolVersion
}) => {
  const { data, isLoading, error } = useQuery(
    getSubnamesCountQueryOptions({ name, protocolVersion }),
  )

  if (error) return <SubnameCountError />
  if (isLoading) return <LoadingSpinner title="Loading..." />

  return <SubnameCountCard name={name} count={data ?? undefined} />
}

// A registry bigname files under another name is counted by the registry itself.
const SubregistrySubnameCount = ({
  name,
  subregistryAddress,
}: {
  readonly name: string
  readonly subregistryAddress: Address
}) => {
  const { data, isLoading, error } = useQuery(
    getRegistryInfoQueryOptions({ address: subregistryAddress }),
  )

  if (error && data === undefined) return <SubnameCountError />
  if (isLoading) return <LoadingSpinner title="Loading..." />
  if (data && isSharedRegistry(name, data))
    return <SubnameCountCard name={name} count={data.labelCount} />

  return <NameSubnameCount name={name} protocolVersion="ENSv2" />
}

const V2SubnameCount = ({ name }: { readonly name: string }) => {
  const { data, isLoading, error } = useQuery(
    getNameRegistriesQueryOptions({ name }),
  )

  if (error && data === undefined) return <SubnameCountError />
  if (isLoading) return <LoadingSpinner title="Loading..." />

  const subregistryAddress = data?.[0]
  if (!subregistryAddress || subregistryAddress === zeroAddress)
    return <NameSubnameCount name={name} protocolVersion="ENSv2" />

  return (
    <SubregistrySubnameCount
      name={name}
      subregistryAddress={subregistryAddress}
    />
  )
}

export const SubnameCount = ({
  name,
  protocolVersion,
}: {
  readonly name: string
  readonly protocolVersion: ProtocolVersion
}) =>
  protocolVersion === 'ENSv2' ? (
    <V2SubnameCount name={name} />
  ) : (
    <NameSubnameCount name={name} protocolVersion={protocolVersion} />
  )
