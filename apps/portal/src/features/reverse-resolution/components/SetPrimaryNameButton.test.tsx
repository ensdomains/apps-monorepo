import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import { SetPrimaryNameButton } from './SetPrimaryNameButton'

const start = vi.fn()
const checkAgain = vi.fn()
const setupReason = vi.fn(() => 'no-permission')
const canChange = vi.fn<() => boolean>()
const refetchPermission = vi.fn()
const hasCheckError = vi.fn(() => false)
const hasResolverPermissionError = vi.fn(() => false)
vi.mock('../hooks/useSetPrimaryNameFlow', () => ({
  useSetPrimaryNameFlow: () => ({
    shouldShowResolverSetup: true,
    setupReason: setupReason(),
    checkAgain,
    hasCheckError: hasCheckError(),
    hasResolverPermissionError: hasResolverPermissionError(),
    isOffered: false,
    transactions: [],
    start,
  }),
}))
vi.mock('@/features/transaction-manager/components/TransactionModal', () => ({
  TransactionModal: () => null,
}))
vi.mock('@/features/resolver/hooks/useCanSetResolver', () => ({
  useCanSetResolver: () => ({ canSet: canChange(), refetchPermission }),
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

it('explains a missing resolver and rechecks setup without submitting a transaction', async () => {
  setupReason.mockReturnValue('missing-resolver')
  canChange.mockReturnValue(false)
  const user = userEvent.setup()
  render(<SetPrimaryNameButton name="sub.alice.eth" isExpired={false} />)
  await user.click(screen.getByRole('button', { name: 'Set primary name' }))
  expect(screen.getByRole('dialog')).toHaveTextContent(/no resolver/i)
  expect(screen.getByRole('dialog')).not.toHaveTextContent(/resolver manager/i)
  await user.click(screen.getByRole('button', { name: 'Check again' }))
  expect(checkAgain).toHaveBeenCalledOnce()
  expect(checkAgain).toHaveBeenCalledWith(refetchPermission)
  expect(start).not.toHaveBeenCalled()
})

it('keeps a failed check actionable without offering a stale resolver change', async () => {
  hasCheckError.mockReturnValue(true)
  canChange.mockReturnValue(true)
  const user = userEvent.setup()
  render(<SetPrimaryNameButton name="sub.alice.eth" isExpired={false} />)
  await user.click(screen.getByRole('button', { name: 'Set primary name' }))
  expect(screen.getByRole('alert')).toHaveTextContent(/try again/i)
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled()
  hasCheckError.mockReturnValue(false)
})

it('hides a stale Change resolver link when only its role check fails', async () => {
  hasResolverPermissionError.mockReturnValue(true)
  canChange.mockReturnValue(true)
  const user = userEvent.setup()
  render(<SetPrimaryNameButton name="sub.alice.eth" isExpired={false} />)
  await user.click(screen.getByRole('button', { name: 'Set primary name' }))
  expect(screen.getByRole('alert')).toHaveTextContent(/change the resolver/i)
  expect(screen.queryByRole('link')).toBeNull()
  expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled()
  hasResolverPermissionError.mockReturnValue(false)
})

it.each([true, false])(
  'opens setup without starting a write (can change resolver: %s)',
  async (canSet) => {
    setupReason.mockReturnValue('no-permission')
    canChange.mockReturnValue(canSet)
    const user = userEvent.setup()
    render(<SetPrimaryNameButton name="claws.paws.eth" isExpired={false} />)
    await user.click(screen.getByRole('button', { name: 'Set primary name' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('claws.paws.eth')
    expect(screen.getByRole('dialog')).toHaveTextContent(/resolver manager/i)
    expect(start).not.toHaveBeenCalled()
    const links = screen
      .queryAllByRole('link')
      .map((link) => link.getAttribute('href'))
    expect(links).toEqual(canSet ? ['/claws.paws.eth/change-resolver'] : [])
  },
)
