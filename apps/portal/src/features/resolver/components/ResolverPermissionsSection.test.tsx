import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { TEST_ACCOUNTS } from '@/test-utils'
import { ResolverPermissionsSection } from './ResolverPermissionsSection'

vi.mock('@/features/roles/components/RoleAccountBadge', () => ({
  RoleAccountBadge: ({ account }: { readonly account: string }) => (
    <span>{account}</span>
  ),
}))

describe('ResolverPermissionsSection', () => {
  it('lists each holder with the permissions every name on the resolver hands it', () => {
    render(
      <ResolverPermissionsSection
        summary={{
          kind: 'listed',
          exposure: 'others',
          isComplete: true,
          holders: [
            {
              account: TEST_ACCOUNTS.bob,
              isYou: false,
              grants: [
                {
                  id: '0',
                  isRoot: true,
                  scope: 'All names',
                  access: {
                    type: 'listed',
                    permissions: ['Set Address', 'Set Text'],
                  },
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
    expect(bob).toHaveTextContent('On every name: Set Address, Set Text')
  })

  it.each([
    ['full', 'On every name: Full control'],
    ['all-records', 'On every name: Can edit every record'],
  ] as const)('collapses a %s grant into one line', (type, line) => {
    render(
      <ResolverPermissionsSection
        summary={{
          kind: 'listed',
          exposure: 'others',
          isComplete: true,
          holders: [
            {
              account: TEST_ACCOUNTS.bob,
              isYou: false,
              grants: [
                { id: '0', isRoot: true, scope: 'All names', access: { type } },
              ],
            },
          ],
        }}
      />,
    )

    const [bob] = within(
      screen.getByRole('list', { name: 'Permission holders' }),
    ).getAllByRole('listitem')
    expect(bob).toHaveTextContent(line)
    expect(bob).not.toHaveTextContent('Set Address')
  })

  it('says the permissions are unavailable instead of listing none', () => {
    render(<ResolverPermissionsSection summary={{ kind: 'unavailable' }} />)

    expect(
      screen.getByText('Resolver permissions unavailable'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('list')).toBeNull()
  })
})
