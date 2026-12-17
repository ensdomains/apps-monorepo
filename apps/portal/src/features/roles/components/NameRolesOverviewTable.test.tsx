import type { Role } from '@ensdomains/ensjs/utils/v2'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { Address } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NameRolesOverviewTable } from './NameRolesOverviewTable'

const REGISTRY: Address = '0x1111111111111111111111111111111111111111'
const ALICE: Address = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

const LOADING = Symbol('loading')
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
  useQuery: (options: { queryKey: readonly unknown[] }) => {
    const data = reads.get(String(options.queryKey[0]))
    return data === LOADING
      ? { data: undefined, error: null, isLoading: true }
      : { data, error: null, isLoading: false }
  },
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
  readonly isEmancipated: boolean | typeof LOADING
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
      screen.getByText(
        /Upgrade is listed because it can replace the registry's code/,
      ),
    ).toBeInTheDocument()
  })

  it('says the registry is emancipated once the chain does, over an indexer still listing removed roles', () => {
    given({
      isPendingUpgrade: false,
      isEmancipated: true,
      roles: ['ROLE_UNREGISTER', 'ROLE_UPGRADE', 'ROLE_REGISTRAR'],
    })

    expect(
      screen.getByText(
        /The registry is emancipated, so no registry-wide role can delete/,
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/Unregister/)).not.toBeInTheDocument()
    expect(screen.queryByText('Upgrade')).not.toBeInTheDocument()
  })

  it('lists the holders while the chain is still asked whether it is emancipated', () => {
    given({
      isPendingUpgrade: false,
      isEmancipated: LOADING,
      roles: ['ROLE_UNREGISTER'],
    })

    expect(screen.getByText('Unregister')).toBeInTheDocument()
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
