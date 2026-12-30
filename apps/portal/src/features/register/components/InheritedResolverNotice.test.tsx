import { render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { InheritedResolverSummary } from '@/features/register/utils/inheritedResolverPermissions'
import { TEST_ACCOUNTS } from '@/test-utils'
import { InheritedResolverNotice } from './InheritedResolverNotice'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    params,
    children,
  }: {
    readonly params: { readonly address: string }
    readonly children: ReactNode
  }) => <a href={`/resolver/${params.address}/roles`}>{children}</a>,
}))

vi.mock('@/features/roles/components/RoleAccountBadge', () => ({
  RoleAccountBadge: ({ account }: { readonly account: string }) => (
    <span>{account}</span>
  ),
}))

const resolver = '0x00000000000000000000000000000000000000aa'

const renderNotice = (summary: InheritedResolverSummary) =>
  render(<InheritedResolverNotice name="leon.eth" summary={summary} />)

describe('InheritedResolverNotice', () => {
  it('says the permissions are still loading, not that there are none', () => {
    renderNotice({ kind: 'loading', resolver })

    expect(
      screen.getByText('Checking who holds permissions on this resolver...'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('says the permissions could not be read and links to the resolver roles', () => {
    renderNotice({ kind: 'unavailable', resolver })

    expect(
      screen.getByText('Resolver permissions unavailable'),
    ).toBeInTheDocument()
    expect(screen.getByRole('link')).toHaveAttribute(
      'href',
      `/resolver/${resolver}/roles`,
    )
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('says a new resolver is set up when none is deployed', () => {
    renderNotice({ kind: 'new', resolver })

    expect(
      screen.getByText('A new resolver will be set up'),
    ).toBeInTheDocument()
    // Nothing is deployed there yet, so the roles page would refuse the address.
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryByRole('list')).toBeNull()
  })

  it('does not claim only the wallet holds roles when the list is partial', () => {
    renderNotice({
      kind: 'existing',
      resolver,
      exposure: 'unconfirmed',
      isComplete: false,
      holders: [],
    })

    expect(
      screen.getByText('Check who holds permissions on this resolver'),
    ).toBeInTheDocument()
    expect(screen.getByText(/may be incomplete/)).toBeInTheDocument()
    expect(screen.queryByText(/Only you/)).toBeNull()
  })

  it('warns when other addresses hold permissions, listing each with its permissions', () => {
    renderNotice({
      kind: 'existing',
      resolver,
      exposure: 'others',
      isComplete: false,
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
        {
          account: TEST_ACCOUNTS.alice.toLowerCase(),
          isYou: true,
          grants: [
            {
              id: '1',
              isRoot: false,
              scope: 'text "avatar"',
              access: { type: 'listed', permissions: ['Set Text'] },
            },
          ],
        },
      ],
    })

    expect(
      screen.getByText(
        "Did you know these addresses can edit this name's records?",
      ),
    ).toBeInTheDocument()
    expect(screen.getByText(/may be incomplete/)).toBeInTheDocument()
    const [bob, you] = within(
      screen.getByRole('list', { name: 'Permission holders' }),
    ).getAllByRole('listitem')
    expect(bob).toHaveTextContent('On every name: Set Address, Set Text')
    expect(bob).not.toHaveTextContent('You')
    expect(you).toHaveTextContent('You')
    expect(you).toHaveTextContent(
      'The text "avatar" record, on every name: Set Text',
    )
  })

  it('does not warn when only the wallet holds permissions', () => {
    renderNotice({
      kind: 'existing',
      resolver,
      exposure: 'only-you',
      isComplete: true,
      holders: [
        {
          account: TEST_ACCOUNTS.alice.toLowerCase(),
          isYou: true,
          grants: [
            {
              id: '0',
              isRoot: true,
              scope: 'All names',
              access: { type: 'listed', permissions: ['Set Text'] },
            },
          ],
        },
      ],
    })

    expect(
      screen.getByText('Only you hold permissions on this resolver'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/may be incomplete/)).toBeNull()
  })
})
