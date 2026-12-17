import type { Role } from '@ensdomains/ensjs/utils/v2'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { Address } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NameRolesOverviewTable } from './NameRolesOverviewTable'

const REGISTRY: Address = '0x1111111111111111111111111111111111111111'
const ALICE: Address = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

const reads = new Map<string, unknown>()

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}))

vi.mock('wagmi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  useConnection: () => ({ address: undefined }),
  useEnsName: () => ({ data: undefined, isLoading: false }),
}))

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: (options: { queryKey: readonly unknown[] }) => ({
    data: reads.get(String(options.queryKey[0])),
    error: null,
    isLoading: false,
  }),
}))

vi.mock('@/features/roles/hooks/useCallerAdminRoles', () => ({
  useCallerAdminRoles: () => new Set<Role>(),
}))

vi.mock('@/features/registry/components/v2/RegistryUpdateNotice', () => ({
  RegistryUpdateNotice: () => null,
}))

vi.mock('@/features/roles/components/RolesAddUserSheet', () => ({
  RolesAddUserSheet: () => null,
}))

const given = ({
  isPendingUpgrade,
  isEmancipated,
  roles,
}: {
  readonly isPendingUpgrade: boolean
  readonly isEmancipated: boolean
  readonly roles: readonly Role[]
}) => {
  reads.set('is-registry-pending-upgrade', isPendingUpgrade)
  reads.set('is-registry-emancipated', isEmancipated)
  reads.set('get-registry-root-role-holders', [{ account: ALICE, roles }])
  render(
    <NameRolesOverviewTable name="sub.alice.eth" registryAddress={REGISTRY} />,
  )
}

describe('NameRolesOverviewTable registry-wide roles', () => {
  beforeEach(() => reads.clear())

  it('lists Upgrade while the registry is not emancipated, and says why', () => {
    given({
      isPendingUpgrade: false,
      isEmancipated: false,
      roles: ['ROLE_UNREGISTER', 'ROLE_UPGRADE', 'ROLE_REGISTRAR'],
    })

    expect(screen.getByText('Unregister, Upgrade')).toBeInTheDocument()
    expect(
      screen.getByText(/Upgrade counts until the registry is emancipated/),
    ).toBeInTheDocument()
  })

  it('says the registry is emancipated once the chain does, over an indexer still listing removed roles', () => {
    given({
      isPendingUpgrade: false,
      isEmancipated: true,
      roles: ['ROLE_UNREGISTER', 'ROLE_UPGRADE', 'ROLE_REGISTRAR'],
    })

    expect(
      screen.getByText(/The registry is emancipated, so nobody can delete/),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Unregister/)).not.toBeInTheDocument()
    expect(screen.queryByText('Upgrade')).not.toBeInTheDocument()
  })

  it('keeps Upgrade on a registry that must be upgraded, whatever it reports', () => {
    given({
      isPendingUpgrade: true,
      isEmancipated: true,
      roles: ['ROLE_UPGRADE'],
    })

    expect(screen.getByText('Upgrade')).toBeInTheDocument()
    expect(
      screen.queryByText(/The registry is emancipated/),
    ).not.toBeInTheDocument()
  })
})
