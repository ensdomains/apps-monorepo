import {
  scopeTransactionId,
  useAtomicBatchSupport,
  useHasDeclinedAtomicUpgrade,
} from '@ens-apps/transaction-manager'
import { useQuery } from '@tanstack/react-query'
import {
  createFileRoute,
  Link,
  Navigate,
  redirect,
  useNavigate,
} from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeftIcon,
  Clock,
  Loader2,
  Lock,
  ShieldX,
} from 'lucide-react'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { match, P } from 'ts-pattern'
import { type Address, zeroAddress } from 'viem'
import { normalize } from 'viem/ens'
import { useConnection } from 'wagmi'
import { ErrorMessage } from '@/components/ErrorMessage'
import { LoadingMessage } from '@/components/LoadingMessage'
import { NotFoundMessage } from '@/components/NotFoundMessage'
import { PageHeading } from '@/components/PageHeading'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { MessageCard } from '@/components/ui/message-card'
import { AddressNameInput } from '@/features/address/components/AddressNameInput'
import { useAddressResolution } from '@/features/address/hooks/useAddressResolution'
import { getEnsOwnerQueryOptions } from '@/features/profile/hooks/useEnsOwner'
import { getSubnameLabelStatusQueryOptions } from '@/features/profile/hooks/useSubnames'
import { getStartOfToday } from '@/features/register/utils/registrationDuration'
import { SubnameExpiryField } from '@/features/registry/components/SubnameExpiryField'
import { prepareCreateSubnameSubmit } from '@/features/registry/helpers/prepareCreateSubnameSubmit'
import { useCreateSubname } from '@/features/registry/hooks/useCreateSubname'
import { getNameRegistriesQueryOptions } from '@/features/registry/hooks/useNameRegistryDiscovery'
import { getIsRegistryPendingUpgradeQueryOptions } from '@/features/registry/queries/getIsRegistryPendingUpgrade'
import {
  type CreateSubnameTarget,
  type CreateSubnameWrite,
  getCreateSubnameTransactions,
  getMissingRegistrarRole,
  getRegistrarAccess,
  getV1SubnameCreateGate,
  prepareCreateSubnameTransactions,
  type RegistrarAccess,
} from '@/features/registry/utils/create-subname.helpers'
import {
  getUpgradeGate,
  settledData,
} from '@/features/registry/utils/pendingUpgradeRegistry'
import {
  DEFAULT_SUBNAME_EXPIRY,
  getSubnameExpirySeconds,
  type SubnameExpiry,
} from '@/features/registry/utils/subnameExpiry'
import { getNameRolesForAccountQueryOptions } from '@/features/roles/hooks/useNameRolesForAccount'
import { TransactionModal } from '@/features/transaction-manager/components/TransactionModal'
import { useFlowAttempt } from '@/features/transaction-manager/hooks/useFlowAttempt'
import { useTransactionModal } from '@/features/transaction-manager/hooks/useTransactionModal'
import type {
  IntentContext,
  Transaction,
} from '@/features/transaction-manager/types'
import { getV1NameStateQueryOptions } from '@/features/transfer/v1/getV1NameState'
import { getV1WrapperAccessQueryOptions } from '@/features/transfer/v1/getV1WrapperAccess'
import { ConnectWalletAlert } from '@/features/wallet/ConnectWalletAlert'
import { useDebouncedValue } from '@/hooks/useDebounce'
import { ROOT_RESOURCE_ID } from '@/lib/resource/resourceId'
import { ensChain } from '@/lib/wagmi'
import { extractErrorMessage } from '@/utils/errors/extractErrorMessage'
import { getLabelRegistrationError } from '@/utils/token/isNormalized'

export const Route = createFileRoute('/$name/create-subname')({
  // ENSv2 is checked per registry below; an unknown protocol can't be.
  beforeLoad: ({ params: { name }, context: { protocolVersion } }) => {
    if (protocolVersion !== undefined) return
    throw redirect({
      to: '/$name/subnames',
      params: { name },
      replace: true,
    })
  },
  component: RouteComponent,
  notFoundComponent: () => <NotFoundMessage />,
})

// --- Page Header (shared across states) ---

interface PageHeaderProps {
  readonly name: string
}

const PageHeader = ({ name }: PageHeaderProps) => (
  <div className="flex flex-col gap-2">
    <Link to="/$name/subnames" params={{ name }}>
      <Button
        variant="ghost"
        className="flex items-center gap-1 -ml-2 text-muted-foreground"
      >
        <ArrowLeftIcon className="size-6" />
        Back
      </Button>
    </Link>
    <PageHeading parent={{ type: 'name', name }}>Create subname</PageHeading>
  </div>
)

function useSyncOwnerWithConnectedAddress(
  connectedAddress: Address | undefined,
  hasUserEdited: React.RefObject<boolean>,
  setOwnerInput: (value: string) => void,
) {
  useEffect(() => {
    if (connectedAddress && !hasUserEdited.current) {
      setOwnerInput(connectedAddress)
    }
  }, [connectedAddress, hasUserEdited, setOwnerInput])
}

interface CreateSubnameFormProps {
  readonly name: string
  readonly target: CreateSubnameTarget
  /** V2 with a wallet connected: the subregistry root roles `register` checks. */
  readonly registrarAccess?: RegistrarAccess
}

const CREATE_SUBNAME_TRANSACTION_ID = 'tx-create-ens-subname'
const LABEL_LOOKUP_DEBOUNCE_MS = 300

/** A V1 create sent as separate transactions can stop after the first, leaving the subname with no resolver. */
const UnfinishedCreateHint = ({ subname }: { readonly subname: string }) => (
  <p className="text-p text-muted-foreground">
    If you started creating it and it did not finish, you hold it without a
    resolver.{' '}
    <Link to="/$name" params={{ name: subname }} className="underline">
      Open {subname}
    </Link>{' '}
    to check it.
  </p>
)

type CreateSubnameSubmission = {
  readonly write: CreateSubnameWrite
  readonly expires: bigint
  readonly owner: Address
  readonly canBatchAtomically: boolean
}

interface ToCreateTransactionsParams {
  readonly submission: CreateSubnameSubmission | null
  readonly isBundled: boolean
  readonly parentName: string
  readonly label: string
  readonly stepTxId: (index: number) => string
  readonly startStep: (index: number) => void
  readonly finish: () => void
}

/** The modal's transactions for a create; each starts the next, the last finishes. */
const toCreateTransactions = ({
  submission,
  isBundled,
  parentName,
  label,
  stepTxId,
  startStep,
  finish,
}: ToCreateTransactionsParams): Transaction[] => {
  const described = getCreateSubnameTransactions(submission?.write, {
    isBundled,
    subname: `${label}.${parentName}`,
    owner: submission?.owner ?? zeroAddress,
  })
  // Only the first is estimated ahead: a later one reverts until the one before
  // it has landed.
  const prepareFirst = submission
    ? ({ walletClient, chainId }: IntentContext) =>
        prepareCreateSubnameTransactions({
          write: submission.write,
          parentName,
          label,
          owner: submission.owner,
          walletClient,
          chainId,
          expires: submission.expires,
          canBatchAtomically: isBundled,
        })[0]
    : undefined
  return described.map(
    (transaction, index): Transaction => ({
      id: stepTxId(index),
      ...transaction,
      ...(index === 0 && { intent: { prepare: prepareFirst } }),
      onStart: () => startStep(index),
      onDone:
        index + 1 < described.length ? () => startStep(index + 1) : finish,
    }),
  )
}

const CreateSubnameForm = ({
  name,
  target,
  registrarAccess,
}: CreateSubnameFormProps) => {
  const navigate = useNavigate()
  const { address: connectedAddress, isConnected } = useConnection()

  const [label, setLabel] = useState('')
  const [ownerInput, setOwnerInput] = useState(connectedAddress ?? '')
  const [prepareError, setPrepareError] = useState<string | null>(null)
  const [expiry, setExpiry] = useState<SubnameExpiry>(DEFAULT_SUBNAME_EXPIRY)
  // Settled at submit: V1 after the label recheck, V2 with the parent's resolver.
  // The expiry, owner and bundling are frozen with it, so the estimate, the
  // transactions and the send match.
  const [submission, setSubmission] = useState<CreateSubnameSubmission | null>(
    null,
  )
  const hasUserEditedOwner = useRef(false)

  const ownerResolution = useAddressResolution(ownerInput)
  const ownerAddress = ownerResolution.address
  const ownerInvalid =
    ownerResolution.status === 'invalid' ||
    ownerResolution.status === 'unresolved' ||
    ownerResolution.status === 'error'

  useSyncOwnerWithConnectedAddress(
    connectedAddress,
    hasUserEditedOwner,
    setOwnerInput,
  )

  const { closeModal: closeTransactionModal, clearTransaction } =
    useTransactionModal()

  // Names the attempt the modal is showing, so a run abandoned mid-flight can't
  // leave a settled actor under the fixed id the next attempt would look up.
  const attempt = useFlowAttempt()
  const createSubnameTxId = scopeTransactionId(
    CREATE_SUBNAME_TRANSACTION_ID,
    attempt.scope,
  )

  const {
    createSubname,
    isPending: isSubmitting,
    isSuccess,
  } = useCreateSubname()

  const trimmedLabel = label.trim()
  const labelError = getLabelRegistrationError(trimmedLabel)
  // One lookup per pause in typing, not per keystroke.
  const lookupLabel = useDebouncedValue(trimmedLabel, LABEL_LOOKUP_DEBOUNCE_MS)
  const isLookupCurrent = lookupLabel === trimmedLabel

  // Asked about the one label rather than read off the list: a name can hold
  // thousands of subnames, and the list is only ever loaded a page at a time.
  const labelStatusQuery = useQuery({
    ...getSubnameLabelStatusQueryOptions(
      target.protocol === 'ENSv1'
        ? { name, label: lookupLabel, protocolVersion: 'ENSv1' }
        : {
            name,
            label: lookupLabel,
            protocolVersion: 'ENSv2',
            registryAddress: target.registryAddress,
          },
    ),
    enabled: Boolean(lookupLabel) && !getLabelRegistrationError(lookupLabel),
  })
  const labelStatus = isLookupCurrent ? labelStatusQuery.data : undefined
  const isLabelTaken = labelStatus === 'registered'
  const isLabelTakenError = isLabelTaken && !isSuccess && !isSubmitting
  const hasLookupFailed = isLookupCurrent && labelStatusQuery.isError
  // V1 `setSubnodeRecord` overwrites an existing subname, and V2 `register`
  // checks a different role for a reserved label, so both wait for the answer.
  const isAvailabilityUnknown = labelStatus === undefined
  const missingRole =
    registrarAccess && labelStatus
      ? getMissingRegistrarRole(registrarAccess, labelStatus)
      : null

  // A declined account upgrade sent nothing from the bundle, so the create
  // continues as separate transactions.
  const canBatchAtomically = useAtomicBatchSupport(ensChain.id)
  const hasDeclinedUpgrade = useHasDeclinedAtomicUpgrade(ensChain.id)
  const isBundled = Boolean(
    submission?.canBatchAtomically && !hasDeclinedUpgrade,
  )

  // The first transaction keeps the plain id; a V1 create's later ones number theirs.
  const stepTxId = (index: number) =>
    index === 0 ? createSubnameTxId : `${createSubnameTxId}-${index}`

  const handleStartStep = (stepIndex: number) => {
    if (!submission || labelError) {
      return
    }

    createSubname({
      write: submission.write,
      label: label.trim(),
      owner: submission.owner,
      parentName: name,
      id: stepTxId(stepIndex),
      stepIndex,
      expires: submission.expires,
      canBatchAtomically: isBundled,
    })
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()

    if (!e.currentTarget.reportValidity()) {
      return
    }

    if (!ownerAddress || !connectedAddress) {
      return
    }

    setPrepareError(null)

    const writeResult = await prepareCreateSubnameSubmit({
      name,
      label: trimmedLabel,
      target,
    })
    if (writeResult.isErr()) {
      setPrepareError(writeResult.error.message)
      return
    }

    setSubmission({
      write: writeResult.value,
      expires: getSubnameExpirySeconds(expiry, getStartOfToday()),
      owner: ownerAddress,
      canBatchAtomically,
    })
    attempt.start(connectedAddress)
  }

  const subname = `${trimmedLabel}.${name}`
  const transactions = toCreateTransactions({
    submission,
    isBundled,
    parentName: name,
    label: trimmedLabel,
    stepTxId,
    startStep: handleStartStep,
    finish: () => {
      closeTransactionModal()
      clearTransaction()
      attempt.end()
      navigate({ to: '/$name', params: { name: subname } })
    },
  })

  return (
    <div className="flex flex-col gap-6 w-full max-w-160 mx-auto">
      <PageHeader name={name} />

      <form onSubmit={handleSubmit} className="flex flex-col gap-6">
        <Field data-invalid={isLabelTakenError || Boolean(labelError)}>
          <FieldLabel htmlFor="label">Subname</FieldLabel>
          <div className="flex items-center gap-2">
            <Input
              id="label"
              name="label"
              placeholder="subname"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="min-w-32 flex-1"
              disabled={isSubmitting || isSuccess}
              required
            />
            <span className="min-w-0 text-base wrap-anywhere">.{name}</span>
          </div>
          {isLabelTakenError && (
            <>
              <p className="text-p text-danger">
                {trimmedLabel}.{name} is already registered.
              </p>
              {target.protocol === 'ENSv1' && (
                <UnfinishedCreateHint subname={`${trimmedLabel}.${name}`} />
              )}
            </>
          )}
          {labelError && <p className="text-p text-danger">{labelError}</p>}
          {match(missingRole)
            .with('ROLE_REGISTRAR', () => (
              <p className="text-p text-danger">
                The connected wallet can only register reserved labels under{' '}
                {name}.
              </p>
            ))
            .with('ROLE_REGISTER_RESERVED', () => (
              <p className="text-p text-danger">
                {trimmedLabel}.{name} is reserved, and the connected wallet
                can’t register reserved labels.
              </p>
            ))
            .with(null, () => null)
            .exhaustive()}
          {hasLookupFailed && (
            <div className="flex items-center gap-2">
              <p className="text-p text-danger">
                Could not check whether {trimmedLabel}.{name} is already
                registered.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => labelStatusQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          )}
        </Field>

        <Field data-invalid={ownerInvalid}>
          <FieldLabel htmlFor="owner">Owner</FieldLabel>
          <AddressNameInput
            id="owner"
            name="owner"
            placeholder="ENS name or HEX address"
            required
            disabled={isSubmitting || isSuccess}
            value={ownerInput}
            onChange={(value) => {
              hasUserEditedOwner.current = true
              setOwnerInput(value)
            }}
            resolution={ownerResolution}
          />
        </Field>

        {target.protocol === 'ENSv2' && (
          <SubnameExpiryField
            expiry={expiry}
            onExpiryChange={setExpiry}
            disabled={isSubmitting || isSuccess}
          />
        )}

        {match({ isConnected, prepareError })
          .with({ isConnected: false }, () => <ConnectWalletAlert />)
          .with({ prepareError: P.string.minLength(1) }, ({ prepareError }) => (
            <p className="text-p text-danger">Error: {prepareError}</p>
          ))
          .otherwise(() => null)}

        <Button
          type="submit"
          disabled={
            !ownerAddress ||
            !isConnected ||
            isLabelTaken ||
            isAvailabilityUnknown ||
            missingRole !== null ||
            Boolean(labelError)
          }
          className="w-full sm:w-fit"
        >
          {match({ isSubmitting, isSuccess })
            .with({ isSubmitting: true }, () => (
              <>
                <Loader2 className="size-4 animate-spin mr-2" />
                Creating...
              </>
            ))
            .with({ isSuccess: true }, () => 'Transaction Complete')
            .otherwise(() => 'Create subname')}
        </Button>
      </form>

      <TransactionModal transactions={transactions} />
    </div>
  )
}

// --- V2: the subname goes on the parent's subregistry ---

interface CreateSubnameContentProps {
  readonly name: string
}

const V2CreateSubname = ({ name }: CreateSubnameContentProps) => {
  const {
    data: registriesData,
    isLoading,
    error,
  } = useQuery(getNameRegistriesQueryOptions({ name }))

  if (isLoading) {
    return <LoadingMessage />
  }

  if (error) {
    return (
      <ErrorMessage
        title="Failed to load registry data"
        description={error.cause?.message || error.message}
      />
    )
  }

  const subregistryAddress = registriesData?.[0]

  if (!subregistryAddress || subregistryAddress === zeroAddress) {
    return (
      <div className="flex flex-col gap-6 w-full max-w-160 mx-auto">
        <PageHeader name={name} />
        <p className="text-muted-foreground">
          This name does not have a subregistry. You must deploy one first to
          create subnames.
        </p>
        <Button asChild variant="default" className="w-fit">
          <Link to="/$name/registry" params={{ name }}>
            Deploy subregistry
          </Link>
        </Button>
      </div>
    )
  }

  return (
    <V2PendingUpgradeGate name={name} registryAddress={subregistryAddress} />
  )
}

/** Back to the subnames list until the registry is confirmed not to be pending an upgrade. */
const V2PendingUpgradeGate = ({
  name,
  registryAddress,
}: {
  readonly name: string
  readonly registryAddress: Address
}) => {
  const pendingUpgrade = useQuery(
    getIsRegistryPendingUpgradeQueryOptions({ registryAddress }),
  )

  if (pendingUpgrade.isPending) return <LoadingMessage />

  if (getUpgradeGate(settledData(pendingUpgrade)) !== 'open')
    return <Navigate to="/$name/subnames" params={{ name }} replace />

  return <V2RegistrarGate name={name} registryAddress={registryAddress} />
}

interface V2RegistrarGateProps {
  readonly name: string
  readonly registryAddress: Address
}

/** `register` checks the subregistry's root roles, so a wallet with neither never sees the form. */
const V2RegistrarGate = ({ name, registryAddress }: V2RegistrarGateProps) => {
  const { address: connectedAddress } = useConnection()
  const rolesQuery = useQuery({
    ...getNameRolesForAccountQueryOptions({
      registryAddress,
      resource: ROOT_RESOURCE_ID,
      account: connectedAddress ?? zeroAddress,
    }),
    select: ({ decoded }) => getRegistrarAccess(decoded),
    enabled: Boolean(connectedAddress),
  })
  const target = { protocol: 'ENSv2', registryAddress } as const

  // The form asks for a wallet before anything can be signed.
  if (!connectedAddress)
    return <CreateSubnameForm name={name} target={target} />

  if (rolesQuery.isLoading) return <LoadingMessage />

  if (rolesQuery.error)
    return (
      <ErrorMessage
        title="Couldn’t check your permissions"
        description={extractErrorMessage(rolesQuery.error, '')}
      />
    )

  const access = rolesQuery.data
  if (!access?.canRegister && !access?.canRegisterReserved)
    return (
      <MessageCard
        icon={<ShieldX className="size-8" />}
        title="You can’t create subnames here"
        description={
          <p>
            Creating a subname needs the registrar role on this name’s
            subregistry, which the connected wallet doesn’t hold.
          </p>
        }
      />
    )

  return (
    <CreateSubnameForm name={name} target={target} registrarAccess={access} />
  )
}

// --- V1: setSubnodeRecord on the registry, or the NameWrapper if wrapped ---

const V1CreateSubname = ({ name: rawName }: CreateSubnameContentProps) => {
  const { address: connectedAddress } = useConnection()
  // `staleTime: 0`: the ownership pages prime this entry, and a name that has
  // since lapsed into grace must not pass the gate on a cached read.
  const stateQuery = useQuery({
    ...getV1NameStateQueryOptions({ name: rawName }),
    staleTime: 0,
  })
  const wrapperAccessQuery = useQuery({
    ...getV1WrapperAccessQueryOptions({
      name: rawName,
      account: connectedAddress ?? zeroAddress,
    }),
    staleTime: 0,
    enabled: !!connectedAddress,
  })

  const cantCheck = (
    <MessageCard
      icon={<AlertTriangle className="size-8" />}
      title="Couldn’t check this name"
      description={
        <p>
          We couldn’t read how this name is held, so we can’t tell whether
          subnames can be created under it. Refresh and try again.
        </p>
      }
    />
  )

  if (stateQuery.isLoading) return <LoadingMessage />

  if (stateQuery.isError) return cantCheck

  // Can't throw: the query already normalised the same input, and every V1
  // hash and write below must use the normalised form.
  const name = normalize(rawName)
  const gate = stateQuery.data
    ? getV1SubnameCreateGate(
        stateQuery.data,
        connectedAddress,
        wrapperAccessQuery.data,
      )
    : ({ reason: 'unowned' } as const)

  // Only an operator approval could lift `not-holder`.
  if (gate.reason === 'not-holder' && !wrapperAccessQuery.data)
    return wrapperAccessQuery.isError ? cantCheck : <LoadingMessage />

  return match(gate)
    .with({ reason: 'ok' }, ({ target }) => (
      <CreateSubnameForm name={name} target={target} />
    ))
    .with({ reason: 'grace' }, () => (
      <MessageCard
        icon={<Clock className="size-8" />}
        title="This name is in its grace period"
        description={
          <p>
            Its registration has lapsed, so no subnames can be created under it
            until it is renewed.
          </p>
        }
        actionButton={{
          label: 'Go to ownership',
          href: `/${name}/ownership`,
          variant: 'outline',
        }}
      />
    ))
    .with({ reason: 'unowned' }, () => (
      <MessageCard
        icon={<AlertTriangle className="size-8" />}
        title="Nobody holds this name"
        description={
          <p>
            It has expired, so there is no owner who could create subnames under
            it.
          </p>
        }
      />
    ))
    .with({ reason: 'burned-fuse' }, () => (
      <MessageCard
        icon={<Lock className="size-8" />}
        title="Subnames are locked"
        description={
          <p>
            This name has burned{' '}
            <span className="font-mono">CANNOT_CREATE_SUBDOMAIN</span>, so no
            new subnames can be created under it.
          </p>
        }
      />
    ))
    .with({ reason: 'not-holder' }, () => (
      <MessageCard
        icon={<ShieldX className="size-8" />}
        title="Only its owner can create subnames"
        description={
          <p>
            The connected wallet doesn’t hold this name. Switch to the wallet
            that owns it to create subnames under it.
          </p>
        }
      />
    ))
    .exhaustive()
}

// --- Route Component (fetches ownerData) ---

function RouteComponent() {
  const { name } = Route.useParams()

  const {
    data: ownerData,
    isLoading,
    error,
  } = useQuery(getEnsOwnerQueryOptions({ name }))

  if (isLoading) {
    return <LoadingMessage />
  }

  if (error) {
    return (
      <ErrorMessage
        title="Failed to load name data"
        description={error.cause?.message || error.message}
      />
    )
  }

  if (!ownerData) {
    return <NotFoundMessage />
  }

  return ownerData.protocolVersion === 'ENSv1' ? (
    <V1CreateSubname name={name} />
  ) : (
    <V2CreateSubname name={name} />
  )
}
