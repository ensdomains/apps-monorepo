import type { GetRecordsReturnType } from '@ensdomains/ensjs/public'
import { useMemo } from 'react'
import type { Address } from 'viem'
import { CardsStackIcon } from '@/assets/icons'
import { DataBlockCard } from '@/features/dashboard/components'
import { recordsToTableData } from '@/utils/records/recordsToTableData'
import { recordDiscovery } from '../recordDiscovery'

export const RecordCount = ({
  name,
  records,
  isPartial,
  isFetching,
}: {
  name: string
  records?: GetRecordsReturnType
  readonly isPartial?: boolean
  readonly isFetching: boolean
  resolverAddress: Address
}) => {
  const recordCount = useMemo(() => {
    if (records) return recordsToTableData(records).length
    else return 0
  }, [records])

  const discovery = recordDiscovery({
    isPartial,
    isFetching,
    count: recordCount,
  })
  return (
    <DataBlockCard
      to="/$name/records"
      params={{ name }}
      icon={CardsStackIcon}
      label={isPartial ? 'Records' : 'Records set'}
      value={
        discovery === 'loading'
          ? 'Loading…'
          : discovery === 'unavailable'
            ? 'Unavailable'
            : discovery === 'partial'
              ? `${recordCount}+`
              : recordCount
      }
    />
  )
}
