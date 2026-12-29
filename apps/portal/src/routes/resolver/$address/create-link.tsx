import { scopeTransactionId } from '@ens-apps/transaction-manager'
import { useQueries, useQuery } from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeftIcon, CircleCheck, Loader2 } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { match } from 'ts-pattern'
import { type Address, isHex } from 'viem'
import { useConnection, usePublicClient } from 'wagmi'
import { CopyButton } from '@/components/CopyButton'
import { ErrorMessage } from '@/components/ErrorMessage'
import { ListLoader } from '@/components/ListLoader/ListLoader'
import { LoadingMessage } from '@/components/LoadingMessage'
import { NotFoundMessage } from '@/components/NotFoundMessage'
import { PageHeading } from '@/components/PageHeading'
import { Button } from '@/components/ui/button'
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from '@/components/ui/combobox'
import { Field, FieldLabel } from '@/components/ui/field'
import { NameAvatar } from '@/features/profile/components/NameAvatar'
import { getHasRolesQueryOptions } from '@/features/registry/hooks/useHasRoles'
import { ResolverCollectionNotice } from '@/features/resolver/components/ResolverCollectionNotice'
import { prepareLinkToNodeTransaction } from '@/features/resolver/helpers/linkRecords'
import {
  hasNodeName,
  matchesNode,
} from '@/features/resolver/helpers/resolverNode'
import { useLinkToNode } from '@/features/resolver/hooks/useLinkToNode'
import { getNodesWithRecordsQueryOptions } from '@/features/resolver/hooks/useNodesWithRecords'
import {
  prefetchResolverPage,
  useResolverNodesList,
} from '@/features/resolver/hooks/useResolverNodesList'
import {
  getResolverOverviewQueryOptions,
  RESOLVER_NODES_PAGE_SIZE,
  type ResolverNode,
} from '@/features/resolver/hooks/useResolverOverview'
import { TransactionModal } from '@/features/transaction-manager/components/TransactionModal'
import { useFlowAttempt } from '@/features/transaction-manager/hooks/useFlowAttempt'
import { useTransactionModal } from '@/features/transaction-manager/hooks/useTransactionModal'
import { useAppWalletClient } from '@/features/wallet/appWalletClient'
import { ConnectWalletAlert } from '@/features/wallet/ConnectWalletAlert'
import { ensChain } from '@/lib/wagmi'
import { extractErrorMessage } from '@/utils/errors/extractErrorMessage'

export const Route = createFileRoute('/resolver/$address/create-link')({
  component: RouteComponent,
  notFoundComponent: () => <NotFoundMessage />,
  loader: ({ params }) => prefetchResolverPage(params.address),
})

interface PageHeaderProps {
  readonly address: Address
}

const PageHeader = ({ address }: PageHeaderProps) => (
  <div className="flex flex-col gap-2">
    <Link to="/resolver/$address/links" params={{ address }}>
      <Button
        variant="ghost"
        className="flex items-center gap-1 -ml-2 text-muted-foreground"
      >
        <ArrowLeftIcon className="size-6" />
        Back
      </Button>
    </Link>
    <PageHeading parent={{ type: 'resolver', address: address }}>
      Link a name
    </PageHeading>
  </div>
)

interface NodeOptionProps {
  readonly node: ResolverNode
}

const NodeOption = ({ node }: NodeOptionProps) => (
  <div className="flex items-center gap-3">
    <NameAvatar
      name={node.name}
      width="28px"
      height="28px"
      rounded="rounded-sm"
    />
    <span className="text-entity-base">{node.displayName ?? node.name}</span>
    <CopyButton value={node.displayName ?? node.name} />
  </div>
)

const CREATE_LINK_TX_ID = 'tx-create-link'

type LinksState = 'loading' | 'unknown' | 'read'

// Until the overview is read, whether a name is linked is unknown.
const toLinksState = (overview: {
  readonly isPending: boolean
  readonly isError: boolean
}): LinksState =>
  match(overview)
    .returnType<LinksState>()
    .with({ isError: true }, () => 'unknown')
    .with({ isPending: true }, () => 'loading')
    .otherwise(() => 'read')

const LinkStateNotice = ({
  name,
  linksState,
  isAlreadyLinked,
}: {
  readonly name: string
  readonly linksState: LinksState
  readonly isAlreadyLinked: boolean
}) =>
  match({ linksState, isAlreadyLinked })
    .with({ linksState: 'loading' }, () => (
      <p className="text-p text-muted-foreground">
        Checking whether this name is already linked…
      </p>
    ))
    .with({ linksState: 'unknown' }, () => (
      <p className="text-p text-muted-foreground">
        Couldn’t check whether this name is already linked. Linking again
        re-points it.
      </p>
    ))
    .with({ isAlreadyLinked: true }, () => (
      <p className="text-p text-danger">
        {name} is already linked to another record. Linking again re-points it;
        the previous record is kept on the resolver.
      </p>
    ))
    .otherwise(() => null)

function RouteComponent() {
  const { address } = Route.useParams()
  const navigate = useNavigate()
  const { address: accountAddress, isConnected } = useConnection()
  const chainId = ensChain.id
  const { data: walletClient } = useAppWalletClient()
  const publicClient = usePublicClient()

  const [fromName, setFromName] = useState<string | null>(null)
  const [toName, setToName] = useState<string | null>(null)
  const [pendingLink, setPendingLink] = useState<{
    readonly fromName: string
    readonly toName: string
  } | null>(null)
  const { closeModal, clearTransaction } = useTransactionModal()
  // Names the attempt the modal is showing, so a link abandoned mid-flight
  // can't leave a settled actor under the fixed id the next attempt looks up.
  const attempt = useFlowAttempt()
  const createLinkTxId = scopeTransactionId(CREATE_LINK_TX_ID, attempt.scope)

  const {
    query: nodesQuery,
    loadedNodes,
    nodes: visibleNodes,
    loader,
  } = useResolverNodesList(address)
  // Only the existing links come from the overview.
  const overview = useQuery(getResolverOverviewQueryOptions({ address }))
  const resolver = overview.data

  const { data: hasLinkRole } = useQuery({
    ...getHasRolesQueryOptions({
      resolverAddress: address,
      roles: ['ROLE_LINK'],
      account: accountAddress as Address,
    }),
    enabled: !!accountAddress,
  })

  const canLink = Boolean(hasLinkRole)

  const nodes = visibleNodes.filter(hasNodeName)
  const nodesByName = new Map(nodes.map((node) => [node.name, node]))
  const optionLabel = (name: string) =>
    nodesByName.get(name)?.displayName ?? name
  const filterOption = (name: string, search: string) => {
    const node = nodesByName.get(name)
    return node !== undefined && matchesNode(node, search)
  }
  const partialSearchHint = loader.canShowMore
    ? `Covers the ${nodes.length} names shown so far. More or All includes the rest.`
    : null
  const existingLinks = resolver?.links ?? []

  // `linkToNode` reverts `InvalidRecord` for a target with no record, and a
  // name can point at this resolver without one, so only recorded names are offered.
  // One read per page of names, so loading more never re-checks the earlier ones.
  const nodeIds = nodes.flatMap((n) => (isHex(n.id) ? [n.id] : []))
  const recordsQuery = useQueries({
    queries: Array.from(
      { length: Math.ceil(nodeIds.length / RESOLVER_NODES_PAGE_SIZE) },
      (_, page) =>
        getNodesWithRecordsQueryOptions({
          address,
          nodes: nodeIds.slice(
            page * RESOLVER_NODES_PAGE_SIZE,
            (page + 1) * RESOLVER_NODES_PAGE_SIZE,
          ),
        }),
    ),
    combine: (results) => ({
      nodesWithRecords: new Set<string>(
        results.flatMap((result) => result.data ?? []),
      ),
      isLoading: results.some((result) => result.isLoading),
      isError: results.some((result) => result.isError),
      refetch: () => {
        for (const result of results) if (result.isError) void result.refetch()
      },
    }),
  })
  const { nodesWithRecords } = recordsQuery

  const nameOptions = nodes.map((n) => n.name)
  const nodeOptions = nodes
    .filter((n) => n.name !== fromName && nodesWithRecords.has(n.id))
    .map((n) => n.name)

  const selectedFromNode = fromName ? (nodesByName.get(fromName) ?? null) : null
  const selectedToNode = toName ? (nodesByName.get(toName) ?? null) : null
  const hasTargetRecord =
    selectedToNode !== null && nodesWithRecords.has(selectedToNode.id)

  const linksState = toLinksState(overview)
  const isAlreadyLinked =
    linksState === 'read' &&
    existingLinks.some((l) => l.namehash === selectedFromNode?.id)

  const mutation = useLinkToNode({
    resolverAddress: address,
    walletClient,
    publicClient,
    chainId,
    id: createLinkTxId,
  })

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!fromName || !toName) return
    mutation.reset()
    setPendingLink({ fromName, toName })
    if (accountAddress) attempt.start(accountAddress)
  }

  if (nodesQuery.isLoading) return <LoadingMessage />
  if (
    nodesQuery.error &&
    !nodesQuery.isFetchNextPageError &&
    loader.status === 'idle'
  )
    return (
      <ErrorMessage
        title="Failed to load resolver"
        description={extractErrorMessage(nodesQuery.error, '')}
      />
    )

  if (loadedNodes.length === 0 && !nodesQuery.hasNextPage) {
    return (
      <div className="flex flex-col gap-6 w-full max-w-160 mx-auto">
        <PageHeader address={address} />
        <p className="text-muted-foreground">
          This resolver has no nodes. A name needs a record here before it can
          be linked to.
        </p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6 w-full max-w-160 mx-auto">
      <PageHeader address={address} />

      <ResolverCollectionNotice
        collection="links"
        status={resolver?.linksStatus}
      />

      <ListLoader {...loader} />

      <form onSubmit={handleSubmit} className="flex flex-col gap-6">
        <Field data-invalid={isAlreadyLinked}>
          <FieldLabel>Name</FieldLabel>
          {partialSearchHint && (
            <p className="text-p text-muted-foreground">{partialSearchHint}</p>
          )}
          <Combobox
            items={nameOptions}
            filter={filterOption}
            itemToStringLabel={optionLabel}
            value={fromName}
            onValueChange={(val) => {
              setFromName(val)
              if (val === toName) setToName(null)
            }}
          >
            <ComboboxInput placeholder="Select a name..." />
            <ComboboxContent>
              <ComboboxList>
                {(name: string) => {
                  const node = nodesByName.get(name)
                  return node ? (
                    <ComboboxItem key={name} value={name}>
                      <NodeOption node={node} />
                    </ComboboxItem>
                  ) : null
                }}
              </ComboboxList>
              <ComboboxEmpty>No names found</ComboboxEmpty>
            </ComboboxContent>
          </Combobox>
          {selectedFromNode && (
            <div className="flex items-center gap-3 p-3 bg-muted rounded-sm">
              <NameAvatar
                name={selectedFromNode.name}
                width="40px"
                height="40px"
                rounded="rounded-sm"
              />
              <div className="flex flex-col gap-0.5 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-entity-base">
                    {optionLabel(selectedFromNode.name)}
                  </span>
                  <CopyButton value={optionLabel(selectedFromNode.name)} />
                </div>
                {selectedFromNode.owner?.id && (
                  <div className="flex items-center gap-2">
                    <span className="text-smallmono text-muted-foreground truncate">
                      {selectedFromNode.owner.id}
                    </span>
                    <CopyButton value={selectedFromNode.owner.id} />
                  </div>
                )}
              </div>
            </div>
          )}
          {fromName && (
            <LinkStateNotice
              name={fromName}
              linksState={linksState}
              isAlreadyLinked={isAlreadyLinked}
            />
          )}
        </Field>

        <Field>
          <FieldLabel>Use the record of</FieldLabel>
          {partialSearchHint && (
            <p className="text-p text-muted-foreground">{partialSearchHint}</p>
          )}
          <Combobox
            items={nodeOptions}
            filter={filterOption}
            itemToStringLabel={optionLabel}
            value={toName}
            onValueChange={setToName}
          >
            <ComboboxInput
              placeholder="Select a name..."
              disabled={!fromName}
            />
            <ComboboxContent>
              <ComboboxList>
                {(name: string) => {
                  const node = nodesByName.get(name)
                  return node ? (
                    <ComboboxItem key={name} value={name}>
                      <NodeOption node={node} />
                    </ComboboxItem>
                  ) : null
                }}
              </ComboboxList>
              <ComboboxEmpty>
                {recordsQuery.isLoading
                  ? 'Checking which names have a record…'
                  : 'No names with a record'}
              </ComboboxEmpty>
            </ComboboxContent>
          </Combobox>
          {recordsQuery.isError && (
            <div className="flex items-center gap-2">
              <p className="text-p text-danger">
                Couldn’t check which names have a record on this resolver.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => recordsQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          )}
          {selectedToNode && (
            <div className="flex items-center gap-3 p-3 bg-muted rounded-sm">
              <NameAvatar
                name={selectedToNode.name}
                width="40px"
                height="40px"
                rounded="rounded-sm"
              />
              <div className="flex flex-col gap-0.5 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-entity-base">
                    {optionLabel(selectedToNode.name)}
                  </span>
                  <CopyButton value={optionLabel(selectedToNode.name)} />
                </div>
                {selectedToNode.owner?.id && (
                  <div className="flex items-center gap-2">
                    <span className="text-smallmono text-muted-foreground truncate">
                      {selectedToNode.owner.id}
                    </span>
                    <CopyButton value={selectedToNode.owner.id} />
                  </div>
                )}
              </div>
            </div>
          )}
        </Field>

        {!isConnected && <ConnectWalletAlert />}
        {isConnected && canLink === false && (
          <p className="text-p text-danger">
            Your account does not have the ROLE_LINK permission on this
            resolver.
          </p>
        )}
        {mutation.error && (
          <p className="text-p text-danger">{mutation.error.message}</p>
        )}

        <Button
          type="submit"
          disabled={
            !fromName ||
            !hasTargetRecord ||
            mutation.isPending ||
            !walletClient ||
            !isConnected ||
            !canLink
          }
          className="w-full sm:w-fit"
        >
          {mutation.isPending ? (
            <>
              <Loader2 className="size-4 animate-spin mr-2" />
              Linking...
            </>
          ) : (
            <>
              <CircleCheck className="size-4" />
              Link name
            </>
          )}
        </Button>
      </form>
      <TransactionModal
        transactions={[
          {
            id: createLinkTxId,
            title: 'Link name',
            transactionName: `Link ${pendingLink?.fromName ?? ''} to the record of ${pendingLink?.toName ?? ''}`,
            intent: {
              prepare: pendingLink
                ? ({ walletClient, chainId }) =>
                    prepareLinkToNodeTransaction({
                      sourceName: pendingLink.fromName,
                      targetName: pendingLink.toName,
                      resolverAddress: address,
                      walletClient,
                      chainId,
                    })
                : undefined,
            },
            onStart: () => {
              if (!pendingLink) return
              mutation.mutate({
                sourceName: pendingLink.fromName,
                targetName: pendingLink.toName,
              })
            },
            onDone: () => {
              closeModal()
              clearTransaction()
              attempt.end()
              setPendingLink(null)
              navigate({
                to: '/resolver/$address/links',
                params: { address },
              })
            },
          },
        ]}
      />
    </div>
  )
}
