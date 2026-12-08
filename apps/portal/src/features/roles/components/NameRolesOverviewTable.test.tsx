import type { Role } from '@ensdomains/ensjs/utils/v2'
import { render, screen } from '@testing-library/react'
import { type Address, labelhash } from 'viem'
import { expect, it, vi } from 'vitest'
import { resourceIdFromChainValue } from '@/lib/resource/resourceId'
import { NameRolesOverviewTable } from './NameRolesOverviewTable'

const REGISTRY: Address = '0x1111111111111111111111111111111111111111'
const RENEWER: Address = '0x000000000000000000000000000000000000a11c'
const MANAGER: Address = '0x0000000000000000000000000000000000000b0b'
const RESOURCE = resourceIdFromChainValue(labelhash('sub'))._unsafeUnwrap()

const holders = new Map<Address, Role[]>([
  [RENEWER, ['ROLE_RENEW', 'ROLE_RENEW_ADMIN']],
  [MANAGER, ['ROLE_RENEW', 'ROLE_SET_RESOLVER']],
])

vi.mock('wagmi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  useConnection: () => ({ address: undefined }),
}))

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: (options: { readonly queryKey: readonly unknown[] }) => {
    const data =
      options.queryKey[0] === 'get-versioned-resource'
        ? RESOURCE
        : options.queryKey[0] === 'get-name-roles-accounts'
          ? { holders, isVerified: true }
          : undefined
    return { data, isLoading: false, error: null }
  },
}))

vi.mock('@/features/roles/hooks/useCallerAdminRoles', () => ({
  useCallerAdminRoles: () => new Set(),
}))

vi.mock('@/features/roles/components/RolesTable', () => ({
  RolesTable: ({
    roles,
  }: {
    readonly roles: ReadonlyMap<Address, readonly Role[]>
  }) => (
    <ul>
      {Array.from(roles, ([account, accountRoles]) => (
        <li key={account}>{`${account}: ${accountRoles.join(',')}`}</li>
      ))}
    </ul>
  ),
}))
vi.mock('@/features/roles/components/RolesAddUserSheet', () => ({
  RolesAddUserSheet: () => null,
}))
vi.mock('@/features/registry/components/v2/RegistryUpdateNotice', () => ({
  RegistryUpdateNotice: () => null,
}))
vi.mock('@/components/EntityBadge', () => ({ EntityBadge: () => null }))

it('leaves Renew on the name out of the role holders it lists', () => {
  render(
    <NameRolesOverviewTable name="sub.chakri.eth" registryAddress={REGISTRY} />,
  )

  expect(
    screen.getAllByRole('listitem').map((item) => item.textContent),
  ).toEqual([`${MANAGER}: ROLE_SET_RESOLVER`])
})
