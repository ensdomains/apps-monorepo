import { computeDedicatedResolverAddress } from '@ens-apps/transaction-manager'
import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { type Address, getAddress } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { walletResolversQueryKey } from '@/features/resolver/queries/getWalletResolvers'
import { ensChain } from '@/lib/wagmi'
import { createTestQueryClient, TEST_ACCOUNTS } from '@/test-utils'
import { truncateAddress } from '@/utils/formatting/truncateAddress'
import { DefaultResolverDialog } from './DefaultResolverDialog'

const wallet = TEST_ACCOUNTS.alice
const walletResolver = computeDedicatedResolverAddress({
  chainId: ensChain.id,
  deployer: wallet,
  owner: wallet,
})
const SECOND: Address = getAddress('0x00000000000000000000000000000000000000bb')

vi.mock('wagmi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('wagmi')>()),
  useConnection: () => ({ address: wallet }),
}))

const openDialog = () => {
  const client = createTestQueryClient()
  client.setQueryData(walletResolversQueryKey({ wallet }), [
    walletResolver,
    SECOND,
  ])
  const onOpenChange = vi.fn()
  const view = render(
    <QueryClientProvider client={client}>
      <DefaultResolverDialog isOpen onOpenChange={onOpenChange} />
    </QueryClientProvider>,
  )
  return { ...view, onOpenChange }
}

const currentDefault = () =>
  within(screen.getByRole('dialog')).getByText(/Current default:/)

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('DefaultResolverDialog', () => {
  it("starts from the wallet's own resolver", () => {
    openDialog()

    expect(currentDefault()).toHaveTextContent(truncateAddress(walletResolver))
  })

  it('shows the saved resolver as the default when settings are reopened', async () => {
    const user = userEvent.setup()
    const first = openDialog()

    await user.selectOptions(
      screen.getByLabelText('Resolver for new names'),
      `Your resolver ${truncateAddress(SECOND)}`,
    )
    await user.click(screen.getByRole('button', { name: 'Save default' }))

    expect(first.onOpenChange).toHaveBeenCalledWith(false)
    first.unmount()

    openDialog()
    expect(currentDefault()).toHaveTextContent(truncateAddress(SECOND))
  })

  it('keeps the previous default when the browser refuses the save', async () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    const user = userEvent.setup()
    const first = openDialog()

    await user.selectOptions(
      screen.getByLabelText('Resolver for new names'),
      `Your resolver ${truncateAddress(SECOND)}`,
    )
    await user.click(screen.getByRole('button', { name: 'Save default' }))

    expect(
      screen.getByText(/couldn't be saved in this browser/),
    ).toBeInTheDocument()
    expect(first.onOpenChange).not.toHaveBeenCalled()
    first.unmount()

    openDialog()
    expect(currentDefault()).toHaveTextContent(truncateAddress(walletResolver))
  })

  it('still opens, and refuses to save, when the browser blocks storage', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError')
    })
    const user = userEvent.setup()
    const { onOpenChange } = openDialog()

    expect(currentDefault()).toHaveTextContent(truncateAddress(walletResolver))
    await user.selectOptions(
      screen.getByLabelText('Resolver for new names'),
      `Your resolver ${truncateAddress(SECOND)}`,
    )
    await user.click(screen.getByRole('button', { name: 'Save default' }))

    expect(
      screen.getByText(/couldn't be saved in this browser/),
    ).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('can be operated with the keyboard alone', async () => {
    const user = userEvent.setup()
    const { onOpenChange } = openDialog()

    // The dialog moves focus to its first control when it opens.
    const select = screen.getByLabelText('Resolver for new names')
    expect(select).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    await user.tab()
    expect(screen.getByRole('button', { name: 'Save default' })).toHaveFocus()
    await user.keyboard('{Enter}')

    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
