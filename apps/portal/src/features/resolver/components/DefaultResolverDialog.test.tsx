import { computeDedicatedResolverAddress } from '@ens-apps/transaction-manager'
import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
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

/** The checks are re-read on every open, so the tests answer the reads instead of seeding a cache. */
const reads = vi.hoisted(() => ({
  hasCode: vi.fn<(resolver: string) => Promise<boolean>>(),
  canSetAddress: vi.fn<() => Promise<boolean>>(),
}))

vi.mock('@/features/resolver/queries/getResolverHasCode', async (original) => {
  const actual =
    await original<
      typeof import('@/features/resolver/queries/getResolverHasCode')
    >()
  return {
    ...actual,
    getResolverHasCodeQueryOptions: (params: {
      readonly resolverAddress: Address
    }) => ({
      queryKey: actual.getResolverHasCodeQueryKey(params),
      queryFn: () => reads.hasCode(params.resolverAddress),
    }),
  }
})
vi.mock(
  '@/features/resolver/queries/getCanSetEthAddressOnResolver',
  async (original) => {
    const actual =
      await original<
        typeof import('@/features/resolver/queries/getCanSetEthAddressOnResolver')
      >()
    return {
      ...actual,
      getCanSetEthAddressOnResolverQueryOptions: (
        params: Parameters<
          typeof actual.getCanSetEthAddressOnResolverQueryKey
        >[0],
      ) => ({
        queryKey: actual.getCanSetEthAddressOnResolverQueryKey(params),
        queryFn: reads.canSetAddress,
      }),
    }
  },
)

const openDialog = ({ secondCanWrite = true } = {}) => {
  const client = createTestQueryClient()
  // The wallet's own resolver has no contract yet, so registration deploys it.
  reads.hasCode.mockImplementation(async (resolver) => resolver === SECOND)
  reads.canSetAddress.mockResolvedValue(secondCanWrite)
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

/** Save is disabled until the chosen resolver's checks have been read. */
const saveWhenChecked = async (user: ReturnType<typeof userEvent.setup>) => {
  const save = screen.getByRole('button', { name: 'Save default' })
  await waitFor(() => expect(save).toBeEnabled())
  await user.click(save)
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
    await saveWhenChecked(user)

    expect(first.onOpenChange).toHaveBeenCalledWith(false)
    first.unmount()

    openDialog()
    expect(currentDefault()).toHaveTextContent(truncateAddress(SECOND))
  })

  it('refuses to save a listed resolver the wallet cannot write', async () => {
    const user = userEvent.setup()
    openDialog({ secondCanWrite: false })

    await user.selectOptions(
      screen.getByLabelText('Resolver for new names'),
      `Your resolver ${truncateAddress(SECOND)}`,
    )

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Your wallet can't edit records on this resolver",
    )
    expect(screen.getByRole('button', { name: 'Save default' })).toBeDisabled()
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
    await saveWhenChecked(user)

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
    await saveWhenChecked(user)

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
    const save = screen.getByRole('button', { name: 'Save default' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.tab()
    expect(save).toHaveFocus()
    await user.keyboard('{Enter}')

    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
