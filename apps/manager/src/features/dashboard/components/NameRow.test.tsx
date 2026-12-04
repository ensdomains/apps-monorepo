import { fireEvent, screen } from '@testing-library/react'
import type { AnchorHTMLAttributes } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render } from '@/utils/test-utils'
import { NameRow } from './NameRow'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, ...props }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props}>{children}</a>
  ),
}))

describe('NameRow', () => {
  it('places grace period badge on the right side of the top row', () => {
    const { getByText } = render(
      <NameRow isInGrace label="expires-in-30-days.eth" nameRole="owner" />,
    )

    const graceBadge = getByText('Grace period').closest('span')
    const ownerBadge = getByText('Owner').closest('span')
    const topRow = graceBadge?.parentElement

    expect(topRow?.firstElementChild).toContainElement(ownerBadge)
    expect(topRow?.firstElementChild).not.toContainElement(graceBadge)
    expect(topRow?.lastElementChild).toBe(graceBadge)
  })

  it('links the manage explorer CTA to the ENS explorer app', () => {
    const { getByText } = render(
      <NameRow cta="manageExplorer" label="fgeorgescu.eth" />,
    )

    const link = getByText('Manage on explorer').closest('a')

    expect(link).toHaveAttribute(
      'href',
      'https://sepolia.explorer.ens.domains/fgeorgescu.eth',
    )
  })

  it.each([
    ['links a known name to its profile', 'ucles.eth', true],
    [
      'shows a name with an unknown label as text, since its profile cannot load',
      `[${'ab'.repeat(32)}].ucles.eth`,
      false,
    ],
  ])('%s', (_, label, isLinked) => {
    const { getByText } = render(<NameRow label={label} />)

    expect(getByText(label).closest('a') !== null).toBe(isLinked)
  })

  it('renders each supplied name role', () => {
    const { getByText } = render(
      <NameRow label="wrapped.eth" nameRoles={['owner', 'manager']} />,
    )

    expect(getByText('Owner')).toBeInTheDocument()
    expect(getByText('Manager')).toBeInTheDocument()
  })

  it('shows an ENSv2 role count that lists the roles on tap', async () => {
    render(
      <NameRow
        heldRoles={{
          count: 3,
          roles: [
            { role: 'ROLE_SET_RESOLVER', isAdmin: true, isUser: true },
            { role: 'ROLE_WAS_RESERVED', isAdmin: false, isUser: true },
          ],
        }}
        label="jringenberg.eth"
        nameRoles={['owner', 'roles']}
      />,
    )

    expect(screen.queryByText('Manager')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '3 Roles' }))

    const list = await screen.findByRole('dialog', {
      name: 'Roles on this name',
    })
    expect(list).toHaveTextContent('Set ResolverAdmin, User')
    expect(list).toHaveTextContent('Was ReservedUser')
  })

  it('keeps the roles open when a mouse clicks the pill it is hovering', async () => {
    render(
      <NameRow
        heldRoles={{
          count: 1,
          roles: [{ role: 'ROLE_SET_RESOLVER', isAdmin: false, isUser: true }],
        }}
        label="a.eth"
        nameRoles={['roles']}
      />,
    )
    const pill = screen.getByRole('button', { name: '1 Role' })

    fireEvent.pointerEnter(pill, { pointerType: 'mouse' })
    await screen.findByRole('dialog', { name: 'Roles on this name' })
    fireEvent.pointerDown(pill, { pointerType: 'mouse' })
    fireEvent.click(pill, { detail: 1 })

    expect(
      screen.getByRole('dialog', { name: 'Roles on this name' }),
    ).toBeInTheDocument()
  })

  it.each(['loading', 'unavailable', { count: 0, roles: [] }] as const)(
    'shows a Roles pill without a count for %j',
    (heldRoles) => {
      render(
        <NameRow heldRoles={heldRoles} label="a.eth" nameRoles={['roles']} />,
      )

      expect(screen.getByText('Roles').tagName).toBe('SPAN')
      expect(screen.queryByRole('button', { name: /Roles/ })).toBeNull()
    },
  )

  it.each([
    [3, '3 subnames'],
    [1, '1 subname'],
    ['pending', 'Counting subnames'],
  ] as const)(
    'shows a %s subname count after the role pills',
    (subnameCount, text) => {
      const { getByText } = render(
        <NameRow
          label="alice.eth"
          nameRole="owner"
          subnameCount={subnameCount}
        />,
      )

      const ownerBadge = getByText('Owner').closest('span')

      expect(ownerBadge?.nextElementSibling).toContainElement(getByText(text))
    },
  )

  it.each([0, 'unavailable'] as const)(
    'shows no subname count for %s',
    (subnameCount) => {
      const { queryByText } = render(
        <NameRow
          label="alice.eth"
          nameRole="owner"
          subnameCount={subnameCount}
        />,
      )

      expect(queryByText(/subname/i)).toBeNull()
    },
  )

  it('shows the subname count on a row with no other pills', () => {
    const { getByText } = render(<NameRow label="alice.eth" subnameCount={2} />)

    expect(getByText('2 subnames')).toBeInTheDocument()
  })

  it('places the primary badge before status and role pills', () => {
    const { getByText } = render(
      <NameRow
        label="wrapped.eth"
        nameRoles={['owner', 'manager']}
        status="eligibleUpgrade"
        verified
      />,
    )

    const primaryBadge = getByText('Primary Name').parentElement
    const leftTags = primaryBadge?.parentElement

    expect(leftTags?.firstElementChild).toBe(primaryBadge)
    expect(Array.from(leftTags?.children ?? [])).toEqual([
      primaryBadge,
      getByText('Eligible for upgrade').closest('span'),
      getByText('Owner').closest('span'),
      getByText('Manager').closest('span'),
    ])
  })

  it('uses the same visual tone for owner and manager roles', () => {
    const { getByText } = render(
      <NameRow label="wrapped.eth" nameRoles={['owner', 'manager']} />,
    )

    const ownerBadge = getByText('Owner').closest('span')
    const managerBadge = getByText('Manager').closest('span')

    expect(managerBadge).toHaveClass(ownerBadge?.className ?? '')
  })

  it('shows when a name in grace expired, and under it when grace ends', () => {
    const { getByText } = render(
      <NameRow
        expiryLabel="August 29, 2026"
        graceEndLabel="November 27, 2026"
        isInGrace
        label="banana.eth"
      />,
    )

    expect(getByText('Expires on').nextElementSibling).toHaveTextContent(
      'August 29, 2026',
    )
    expect(getByText('Grace period ends').nextElementSibling).toHaveTextContent(
      'November 27, 2026',
    )
  })

  it('shows non-expiring names without the expires-on prefix', () => {
    const { getByText, queryByText } = render(
      <NameRow expiryLabel="Does not expire" label="pokemon.fgeorgescu.eth" />,
    )

    expect(getByText('Does not expire')).toBeInTheDocument()
    expect(queryByText('Expires on')).not.toBeInTheDocument()
  })

  it.each([
    ['loaded', false],
    ['loading', true],
  ])(
    'marks a selected name with a single check while its avatar is %s',
    (_, avatarPending) => {
      const { container, getByRole } = render(
        <NameRow
          avatarPending={avatarPending}
          isSelected
          label="thanksv1rtl.eth"
          selectable
        />,
      )

      expect(
        getByRole('button', { name: 'Deselect thanksv1rtl.eth' }),
      ).toHaveAttribute('aria-pressed', 'true')
      expect(container.querySelectorAll('.lucide-check')).toHaveLength(1)
    },
  )

  it('states the expiry once, with the warning and the date, when the name expires soon', () => {
    const { container, getAllByText, getByText, queryByText } = render(
      <NameRow
        expiringInDays={18}
        expiryLabel="November 24, 2026"
        label="thanksv1rtl.eth"
      />,
    )

    expect(getAllByText(/Expires/)).toHaveLength(1)
    expect(getByText('Expires in 18 days')).toBeInTheDocument()
    expect(getByText('November 24, 2026')).toBeInTheDocument()
    expect(queryByText('Expires on')).not.toBeInTheDocument()
    expect(container.firstElementChild?.childElementCount).toBe(2)
  })

  it('keeps the grace period badge instead of the expiry warning for a name in grace', () => {
    const { getByText, queryByText } = render(
      <NameRow
        expiringInDays={18}
        expiryLabel="November 24, 2026"
        isInGrace
        label="thanksv1rtl.eth"
      />,
    )

    expect(getByText('Grace period')).toBeInTheDocument()
    expect(getByText('Expires on')).toBeInTheDocument()
    expect(queryByText('Expires in 18 days')).not.toBeInTheDocument()
  })

  it('does not render the renew menu item when the name cannot be renewed', () => {
    const { queryByText } = render(
      <NameRow canRenew={false} label="pokemon.fgeorgescu.eth" />,
    )

    expect(queryByText('Renew name')).not.toBeInTheDocument()
  })
})
