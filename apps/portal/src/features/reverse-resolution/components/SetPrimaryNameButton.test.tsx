import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import { SetPrimaryNameButton } from './SetPrimaryNameButton'

const start = vi.fn()
const canChange = vi.fn<() => boolean>()
vi.mock('../hooks/useSetPrimaryNameFlow', () => ({
  useSetPrimaryNameFlow: () => ({
    shouldShowResolverSetup: true,
    isOffered: false,
    transactions: [],
    start,
  }),
}))
vi.mock('@/features/transaction-manager/components/TransactionModal', () => ({
  TransactionModal: () => null,
}))
vi.mock('@/features/resolver/hooks/useCanSetResolver', () => ({
  useCanSetResolver: () => ({ canSet: canChange() }),
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    params,
    children,
  }: {
    readonly to: string
    readonly params: { readonly name: string }
    readonly children: ReactNode
  }) => <a href={to.replace('$name', params.name)}>{children}</a>,
}))

it.each([true, false])(
  'opens setup without starting a write (can change resolver: %s)',
  async (canSet) => {
    canChange.mockReturnValue(canSet)
    const user = userEvent.setup()
    render(<SetPrimaryNameButton name="claws.paws.eth" isExpired={false} />)
    await user.click(screen.getByRole('button', { name: 'Set primary name' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('claws.paws.eth')
    expect(start).not.toHaveBeenCalled()
    const links = screen
      .queryAllByRole('link')
      .map((link) => link.getAttribute('href'))
    expect(links).toEqual(canSet ? ['/claws.paws.eth/change-resolver'] : [])
  },
)
