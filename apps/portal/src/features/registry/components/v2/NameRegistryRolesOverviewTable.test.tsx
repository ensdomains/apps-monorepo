import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { NameRegistryRolesOverviewTable } from './NameRegistryRolesOverviewTable'

const OWN_REGISTRY = '0x1111111111111111111111111111111111110001'
const PARENT_REGISTRY = '0x1111111111111111111111111111111111110002'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    params,
  }: {
    children: ReactNode
    to: string
    params: { address: string }
  }) => <a href={to.replace('$address', params.address)}>{children}</a>,
}))

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQuery: (options: { queryKey: readonly unknown[] }) =>
    options.queryKey[0] === 'nameRegistries'
      ? { data: [OWN_REGISTRY, PARENT_REGISTRY], isLoading: false, error: null }
      : { data: undefined, isLoading: false, error: null },
}))

vi.mock('@/features/roles/components/RoleContractGate', () => ({
  RoleContractGate: ({ children }: { children: ReactNode }) => children,
}))

vi.mock('@/features/registry/components/v2/RegistryRolesTable', () => ({
  RegistryRolesTable: () => null,
}))

describe('NameRegistryRolesOverviewTable', () => {
  it("links to the name's own registry, not its parent's", () => {
    render(<NameRegistryRolesOverviewTable name="sub.elephant.eth" />)

    const link = screen.getByRole('link', { name: 'View and manage' })
    expect(link).toHaveAttribute('href', `/registry/${OWN_REGISTRY}/roles`)
  })
})
