import { ScrollTextIcon } from 'lucide-react'
import { useState } from 'react'
import type { Hash } from 'viem'
import { useTransactionReceipt } from 'wagmi'
import { CopyableRecord } from '@/components/CopyableRecord'
import { InfoRow } from '@/components/InfoCard'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  getEventFieldType,
  getEventSignature,
} from '@/utils/ens/eventSignatures'
import { formatEventValue } from '@/utils/ens/formatEventValue'
import { truncateAddress } from '@/utils/formatting/truncateAddress'
import { filterEventDetailsMetadata } from '@/utils/history/filterEventDetailsMetadata'
import { parseEventLogIndex } from '@/utils/history/parseEventLogIndex'
import type { ENSEvent } from '@/utils/history/transformHistoryToEvents'

interface EventDataProps {
  event: ENSEvent
  txHash: Hash
  /** Events of this transaction read from the same log, this one included. */
  logShares: number
}

const EventData = ({ event, txHash, logShares }: EventDataProps) => {
  const [showDecoded, setShowDecoded] = useState(true)

  const { data: receipt } = useTransactionReceipt({
    hash: txHash,
  })

  // Find the matching log for this event by matching the log index from the event ID
  const parsedLogIndex = parseEventLogIndex(event.id)

  // Match by logIndex property
  const eventLog = receipt?.logs.find((log) => log.logIndex === parsedLogIndex)

  // Filter out metadata fields from details
  const dataFields = filterEventDetailsMetadata(event.details)

  return (
    <div>
      <div className="flex w-full items-center justify-between">
        <h4 className="text-caps text-foreground leading-none">Data</h4>

        <div className="mb-4 flex items-center gap-3">
          <Label htmlFor="showDecoded">
            {showDecoded ? 'Decoded' : 'Encoded'}
          </Label>
          <Switch
            checked={showDecoded}
            onCheckedChange={() => setShowDecoded((prev) => !prev)}
          />
        </div>
      </div>

      {showDecoded ? (
        <div className="overflow-auto rounded-sm border">
          <Table className="[&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4">
            <TableHeader>
              <TableRow>
                <TableHead className="w-12">#</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Data</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {dataFields.map(([key, value], index) => (
                <TableRow key={key} className="hover:bg-muted">
                  <TableCell className="h-10 py-0 text-base">{index}</TableCell>
                  <TableCell className="h-10 py-0 text-base">{key}</TableCell>
                  <TableCell className="h-10 py-0 text-base">
                    {getEventFieldType(event.type, key)}
                  </TableCell>
                  <TableCell className="h-10 py-0 text-base">
                    <CopyableRecord
                      value={String(value)}
                      displayValue={
                        <span className="break-all">
                          {formatEventValue(key, value)}
                        </span>
                      }
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <div className="rounded-sm bg-muted p-4">
          {eventLog ? (
            <div className="space-y-4">
              {logShares > 1 && (
                <p className="text-muted-foreground text-small">
                  The same log as {logShares - 1} other{' '}
                  {logShares === 2 ? 'event' : 'events'} in this transaction:
                  the indexer reads several events from it.
                </p>
              )}
              <div>
                <p className="mb-2 font-medium text-muted-foreground text-small">
                  Data:
                </p>
                <CopyableRecord
                  value={eventLog.data}
                  displayValue={
                    <p className="break-all text-foreground text-smallmono">
                      {eventLog.data}
                    </p>
                  }
                />
              </div>
              {eventLog.topics.length > 0 && (
                <div>
                  <p className="mb-2 font-medium text-muted-foreground text-small">
                    Topics:
                  </p>
                  <div className="space-y-2">
                    {eventLog.topics.map((topic, i) => (
                      <CopyableRecord
                        key={topic}
                        value={topic}
                        displayValue={
                          <p className="break-all text-foreground text-smallmono">
                            [{i}]: {topic}
                          </p>
                        }
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className="text-muted-foreground text-small">
              Encoded data not available. Transaction receipt may still be
              loading.
            </p>
          )}
        </div>
      )}
    </div>
  )
}

interface TransactionEventsProps {
  events: ENSEvent[]
  txHash: Hash
}

export const TransactionEvents = ({
  events,
  txHash,
}: TransactionEventsProps) => {
  if (events.length === 0) {
    return (
      <div className="py-6 text-center text-muted-foreground">
        No events found
      </div>
    )
  }

  const firstEventId = `${events[0].id}-0`
  const logShares = (id: string) =>
    events.filter((other) => other.id === id).length

  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-caps text-foreground leading-none">
        {events.length} events
      </h3>
      <div className="overflow-hidden rounded-sm border">
        <Tabs defaultValue={firstEventId} className="w-full">
          <div className="overflow-x-auto">
            <TabsList className="inline-flex w-full justify-start rounded-none p-0">
              {events.map((event, index) => (
                <TabsTrigger
                  // biome-ignore lint/suspicious/noArrayIndexKey: the index is part of the tab's stable value (multiple events can share an id within one transaction) and mirrors the value prop used for tab matching
                  key={`${event.id}-${index}`}
                  value={`${event.id}-${index}`}
                  className="whitespace-nowrap py-4"
                >
                  {event.type}{' '}
                  {events.filter((e) => e.type === event.type).length > 1
                    ? `#${index + 1}`
                    : ''}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>

          {events.map((event, index) => (
            <TabsContent
              // biome-ignore lint/suspicious/noArrayIndexKey: the index is part of the tab's stable value (multiple events can share an id within one transaction) and mirrors the value prop used for tab matching
              key={`${event.id}-${index}`}
              value={`${event.id}-${index}`}
              className="p-6"
            >
              <div className="flex flex-col gap-8">
                <div className="flex w-full flex-col gap-4">
                  <div className="flex w-full flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <CopyableRecord
                      value={event.type}
                      displayValue={
                        <h3 className="font-medium text-h3 leading-7">
                          {event.type}
                        </h3>
                      }
                    />

                    <Button variant="ghost" asChild size="sm">
                      <a
                        href="https://github.com/ensdomains/ens-contracts"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1.5"
                      >
                        <ScrollTextIcon />
                        <span className="text-base">Go to docs</span>
                      </a>
                    </Button>
                  </div>
                  <div className="[&_[data-slot=info-row]]:px-0">
                    <InfoRow label="Transaction">
                      <CopyableRecord
                        value={txHash}
                        displayValue={
                          <span className="flex items-center gap-1">
                            {truncateAddress(txHash, 10, 8, '...')}
                          </span>
                        }
                        className="min-w-0 flex-1 text-base"
                      />
                    </InfoRow>
                    <InfoRow label="Event">
                      <CopyableRecord
                        value={getEventSignature(event.type)}
                        displayValue={
                          <div className="w-full max-w-110">
                            {getEventSignature(event.type)}
                          </div>
                        }
                        truncate={false}
                      />
                    </InfoRow>
                  </div>
                </div>
                <EventData
                  event={event}
                  txHash={txHash}
                  logShares={logShares(event.id)}
                />
              </div>
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </div>
  )
}
