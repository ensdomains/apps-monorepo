import {
  decodeRoleCounts,
  type Role,
  registryRoles,
} from '@ensdomains/ensjs/utils/v2'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { Address } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RegistryEmancipationStatus } from './RegistryEmancipationStatus'

const REGISTRY: Address = '0x1111111111111111111111111111111111111111'
const ALICE: Address = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

type Read = {
  readonly data?: unknown
  readonly error?: Error | null
  readonly isLoading?: boolean
  readonly isFetching?: boolean
}

const reads = new Map<string, Read>()

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}))

vi.mock('wagmi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  useEnsName: () => ({ data: undefined, isLoading: false }),
}))

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: (options: { queryKey: readonly unknown[] }) => ({
    data: undefined,
    error: null,
    isLoading: false,
    isFetching: false,
    ...reads.get(String(options.queryKey[0])),
  }),
}))

const given = ({
  isPendingUpgrade = false,
  isEmancipated,
  roles = [],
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

describe('RegistryEmancipationStatus', () => {
  beforeEach(() => reads.clear())

  it('names the switches to turn off, and says Upgrade can stay', () => {
    given({
      isEmancipated: { data: false },
      roles: ['ROLE_REGISTRAR', 'ROLE_UNREGISTER', 'ROLE_UNREGISTER_ADMIN'],
    })

    expect(screen.getByText('Not emancipated')).toBeInTheDocument()
    expect(screen.getByText('Unregister: Admin, User')).toBeInTheDocument()
    expect(
      screen.getByText(/Upgrade can stay: it doesn't stop emancipation/),
    ).toBeInTheDocument()
  })

  it.each<[string, Read, boolean]>([
    ['the indexer has not caught up', { data: [] }, false],
    ['the holders could not be read', { error: new Error('down') }, true],
  ])('still says it is not emancipated when %s', (_, holders, isError) => {
    given({ isEmancipated: { data: false }, holders })

    expect(screen.getByText('Not emancipated')).toBeInTheDocument()
    expect(
      screen.getByText(/Some accounts hold registry-wide roles/),
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/Couldn't load which accounts they are/) !== null,
    ).toBe(isError)
  })

  it('says when a role can never be turned off, as nobody holds its Admin', () => {
    reads.set('registry-root-role-counts', {
      data: { ...decodeRoleCounts(0n, registryRoles), ROLE_UNREGISTER: 1 },
    })
    given({ isEmancipated: { data: false }, roles: ['ROLE_UNREGISTER'] })

    expect(
      screen.getByText(
        /No account holds the Admin role for Unregister, so it can't be turned off/,
      ),
    ).toBeInTheDocument()
  })

  it('keeps a switch while the on-chain counts refresh over a cached zero', () => {
    reads.set('registry-root-role-counts', {
      data: decodeRoleCounts(0n, registryRoles),
      isFetching: true,
    })
    given({ isEmancipated: { data: false }, roles: ['ROLE_UNREGISTER'] })

    expect(screen.getByText('Unregister: User')).toBeInTheDocument()
  })

  it('says the registry is emancipated without waiting for the holders', () => {
    given({ isEmancipated: { data: true }, holders: { isLoading: true } })

    expect(screen.getByText('Emancipated')).toBeInTheDocument()
  })

  it('says the registry is emancipated once the chain does', () => {
    given({ isEmancipated: { data: true }, roles: ['ROLE_UNREGISTER'] })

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
