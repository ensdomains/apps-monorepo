import type { Role } from '@ensdomains/ensjs/utils/v2'
import { render, screen } from '@testing-library/react'
import type { Address } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RegistryEmancipationStatus } from './RegistryEmancipationStatus'

const REGISTRY: Address = '0x1111111111111111111111111111111111111111'
const ALICE: Address = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

type Read = {
  readonly data?: unknown
  readonly error?: Error | null
  readonly isLoading?: boolean
}

const reads = new Map<string, Read>()

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: (options: { queryKey: readonly unknown[] }) => ({
    data: undefined,
    error: null,
    isLoading: false,
    ...reads.get(String(options.queryKey[0])),
  }),
}))

const given = ({
  isPendingUpgrade = false,
  isEmancipated,
  roles = ['ROLE_UNREGISTER'],
  holders = { data: [{ account: ALICE, roles }] },
}: {
  readonly isPendingUpgrade?: boolean
  readonly isEmancipated: Read
  readonly roles?: readonly Role[]
  readonly holders?: Read
}) => {
  reads.set('is-registry-pending-upgrade', { data: isPendingUpgrade })
  reads.set('is-registry-emancipated', isEmancipated)
  reads.set('get-registry-root-role-holders', holders)
  render(<RegistryEmancipationStatus address={REGISTRY} />)
}

const pointsAtBlueChecks = () =>
  screen.queryByText(/The permissions that confer that status are marked/) !==
  null

describe('RegistryEmancipationStatus', () => {
  beforeEach(() => reads.clear())

  it('says it is not emancipated and points at the blue checks', () => {
    given({ isEmancipated: { data: false } })

    expect(screen.getByRole('status')).toHaveTextContent('Not emancipated')
    expect(pointsAtBlueChecks()).toBe(true)
  })

  it.each<[string, Read]>([
    ['the indexer has not caught up', { data: [] }],
    ['the holders could not be read', { error: new Error('down') }],
  ])(
    'still says it is not emancipated when %s, without pointing at checks that are not drawn',
    (_, holders) => {
      given({ isEmancipated: { data: false }, holders })

      expect(screen.getByText('Not emancipated')).toBeInTheDocument()
      expect(pointsAtBlueChecks()).toBe(false)
      expect(screen.getByText(/aren't listed below/)).toBeInTheDocument()
    },
  )

  it('waits for the holders before saying it is not emancipated', () => {
    given({ isEmancipated: { data: false }, holders: { isLoading: true } })

    expect(screen.queryByText('Not emancipated')).not.toBeInTheDocument()
  })

  it('says the registry is emancipated without waiting for the holders', () => {
    given({ isEmancipated: { data: true }, holders: { isLoading: true } })

    expect(screen.getByText('Emancipated')).toBeInTheDocument()
    expect(screen.queryByText('Not emancipated')).not.toBeInTheDocument()
  })

  it('never calls a registry that must be upgraded emancipated', () => {
    given({ isPendingUpgrade: true, isEmancipated: { data: true } })

    expect(screen.queryByText('Emancipated')).not.toBeInTheDocument()
    expect(screen.queryByText('Not emancipated')).not.toBeInTheDocument()
  })

  it('says so when the chain could not be asked', () => {
    given({ isEmancipated: { error: new Error('rpc down') } })

    expect(
      screen.getByText(/Couldn't check whether this registry is emancipated/),
    ).toBeInTheDocument()
  })
})
