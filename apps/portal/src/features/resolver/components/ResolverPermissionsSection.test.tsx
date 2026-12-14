import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TEST_ACCOUNTS } from '@/test-utils'
import { ResolverPermissionsSection } from './ResolverPermissionsSection'

vi.mock('@/features/roles/components/RoleAccountBadge', () => ({
  RoleAccountBadge: ({ account }: { readonly account: string }) => (
    <span>{account}</span>
  ),
}))

const resolver = '0x00000000000000000000000000000000000000aa'

describe('ResolverPermissionsSection', () => {
  it('lists each holder with the permissions every name on the resolver hands it', () => {
    render(
      <ResolverPermissionsSection
        summary={{
          kind: 'existing',
          resolver,
          exposure: 'others',
          isComplete: true,
          holders: [
            {
              account: TEST_ACCOUNTS.bob,
              isYou: false,
              grants: [
                {
                  id: '0',
                  scope: 'All names',
                  permissions: ['Set Address', 'Set Text'],
                },
              ],
            },
          ],
        }}
      />,
    )

    expect(
      screen.getByText(
        'These addresses can edit the records of every name on this resolver',
      ),
    ).toBeInTheDocument()
    const [bob] = within(
      screen.getByRole('list', { name: 'Permission holders' }),
    ).getAllByRole('listitem')
    expect(bob).toHaveTextContent(TEST_ACCOUNTS.bob)
    expect(bob).toHaveTextContent('All names: Set Address, Set Text')
  })

  it('says the permissions are unavailable instead of listing none', () => {
    render(
      <ResolverPermissionsSection
        summary={{ kind: 'unavailable', resolver }}
      />,
    )

    expect(
      screen.getByText('Resolver permissions unavailable'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('list')).toBeNull()
  })
})
