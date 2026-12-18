import { render, screen } from '@testing-library/react'
import type { Address } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RegistryRootRoles } from '@/features/roles/hooks/useRegistryRootRoleHolders'
import { RegistryRolesTable } from './RegistryRolesTable'

const registry: Address = '0x1111111111111111111111111111111111111111'
const holder: Address = '0xaAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa'

let roles: RegistryRootRoles

vi.mock('wagmi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  useWalletClient: () => ({ data: undefined }),
}))

vi.mock('@tanstack/react-query', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-query')>(
    '@tanstack/react-query',
  )
  return {
    ...actual,
    useQuery: (options: { queryKey: readonly unknown[] }) =>
      options.queryKey[0] === 'get-registry-root-role-holders'
        ? { data: roles, isLoading: false, error: null }
        : { data: undefined, isLoading: false, error: null },
  }
})

vi.mock('@/features/roles/hooks/useCallerAdminRoles', () => ({
  useCallerAdminRoles: () => new Set(),
}))

vi.mock('@/features/roles/components/roleTableColumns', async (original) => ({
  ...(await original<
    typeof import('@/features/roles/components/roleTableColumns')
  >()),
  UserCell: ({ account }: { account: Address }) => <span>{account}</span>,
}))

const note = () => screen.queryByText(/roles inherited from a parent registry/)

describe('RegistryRolesTable', () => {
  beforeEach(() => {
    roles = {
      holders: [{ account: holder, roles: ['ROLE_REGISTRAR'] }],
      areOperatorRolesUnlisted: false,
    }
  })

  it('lists the holders with no note when the list is complete', () => {
    render(<RegistryRolesTable address={registry} disableEdit />)

    expect(screen.getByText(holder)).toBeInTheDocument()
    expect(note()).not.toBeInTheDocument()
  })

  it('notes that inherited or contract-derived registry roles may be absent', () => {
    roles = { ...roles, areOperatorRolesUnlisted: true }

    render(<RegistryRolesTable address={registry} disableEdit />)

    expect(screen.getByText(holder)).toBeInTheDocument()
    expect(note()).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each<[boolean, number]>([
    [true, 3],
    [false, 0],
  ])(
    'with blockers shown: %s, marks %i held roles as blocking emancipation',
    (shouldMarkEmancipationBlockers, marked) => {
      roles = {
        holders: [
          {
            account: holder,
            roles: [
              'ROLE_REGISTRAR',
              'ROLE_UPGRADE',
              'ROLE_UNREGISTER',
              'ROLE_UNREGISTER_ADMIN',
              'ROLE_CAN_TRANSFER_ADMIN',
            ],
          },
        ],
        areOperatorRolesUnlisted: false,
      }

      render(
        <RegistryRolesTable
          address={registry}
          disableEdit
          shouldMarkEmancipationBlockers={shouldMarkEmancipationBlockers}
        />,
      )

      expect(screen.queryAllByText('Blocks emancipation')).toHaveLength(marked)
    },
  )

  it('keeps the note when no holder is listed', () => {
    roles = { holders: [], areOperatorRolesUnlisted: true }

    render(<RegistryRolesTable address={registry} disableEdit />)

    expect(screen.getByText('No role holders yet')).toBeInTheDocument()
    expect(note()).toBeInTheDocument()
  })
})
