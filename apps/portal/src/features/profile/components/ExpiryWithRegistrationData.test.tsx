import { QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { createTestQueryClient } from '@/test-utils/providers'
import { useFirstToExpire } from '../hooks/useFirstToExpire'
import { useGraceStatus } from '../hooks/useGraceStatus'
import { ExpiryWithRegistrationData } from './ExpiryWithRegistrationData'

const PARENT_EXPIRY = Date.UTC(2030, 5, 15) / 1000
const OWN_EXPIRY = Date.UTC(2034, 10, 4) / 1000
const REGISTERED_AT = Date.UTC(2026, 10, 4) / 1000

/** Unix-second expiries by name; null never expires. */
const EXPIRIES: Readonly<Record<string, number | null>> = {
  'parent.eth': PARENT_EXPIRY,
  'beep.unread.eth': OWN_EXPIRY,
  'beep.parent.eth': OWN_EXPIRY,
  'right.parent.eth': null,
  'v1.parent.eth': null,
  'sub.unread.eth': null,
  'sub.slow.eth': null,
}

const tokenRead = vi.fn<() => Promise<bigint>>()
const scan = vi.fn<(id: string | undefined) => null | Promise<null>>(() => null)
vi.mock('../hooks/useTokenId', () => ({
  getTokenIdQueryOptions: () => ({ queryKey: ['token'], queryFn: tokenRead }),
}))
vi.mock('../hooks/useRegistrationData', () => ({
  getNativeRegistrationQueryOptions: ({ tokenId }: { tokenId?: string }) => ({
    queryKey: ['grant', tokenId],
    queryFn: () => scan(tokenId),
  }),
  getRegistrationDataQueryOptions: ({ name }: { name: string }) => ({
    queryKey: ['registrationData', name],
    queryFn: () => {
      if (name === 'unread.eth') throw new Error('read failed')
      if (name === 'slow.eth') return new Promise(() => {})
      if (name === 'native.eth')
        return {
          registeredAt: null,
          expiry: OWN_EXPIRY,
          registrationRegistry: '0x1111111111111111111111111111111111111111',
        }
      return {
        createdAt: null,
        registeredAt: REGISTERED_AT,
        expiry: EXPIRIES[name] ?? null,
        graceEnd: null,
      }
    },
  }),
  getRegistrationTxQueryOptions: () => ({
    queryKey: ['registrationTx'],
    queryFn: () => null,
  }),
}))

vi.mock('@/utils/blockExplorer/useBlockExplorerUrl', () => ({
  useBlockExplorerTxUrl: () => undefined,
}))

vi.mock('@/components/EntityBadge', () => ({
  EntityBadge: ({ children }: { children?: React.ReactNode }) => (
    <span>{children}</span>
  ),
}))

vi.mock('../hooks/useV1Expiry', () => ({
  getV1ExpiryQueryOptions: () => ({
    queryKey: ['v1Expiry'],
    queryFn: () => Promise.reject(new Error('offline')),
  }),
}))

const rowText = (label: string) =>
  screen.getByText(label).parentElement?.parentElement?.textContent ?? ''

const renderExpiry = (
  name: string,
  protocolVersion: 'ENSv1' | 'ENSv2' = 'ENSv2',
) =>
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <ExpiryWithRegistrationData
        name={name}
        protocolVersion={protocolVersion}
      />
    </QueryClientProvider>,
  )

describe('ExpiryWithRegistrationData', () => {
  it('keeps a verified grant after a failed token refresh and an empty scan', async () => {
    const client = createTestQueryClient()
    client.setQueryData(['token'], 1n)
    client.setQueryData(['grant', '1'], {
      registeredAt: REGISTERED_AT,
      transactionHash: '0x1234567890abcdef',
    })
    tokenRead.mockRejectedValueOnce(new Error('offline'))
    scan.mockReturnValueOnce(null)
    render(
      <QueryClientProvider client={client}>
        <ExpiryWithRegistrationData name="native.eth" protocolVersion="ENSv2" />
      </QueryClientProvider>,
    )
    await waitFor(() =>
      expect(client.getQueryData(['grant', undefined])).toBeNull(),
    )
    expect(screen.getByText('Registered')).toBeVisible()
  })
  it('keeps the verified grant while recovering from a failed token refresh', async () => {
    const client = createTestQueryClient()
    client.setQueryData(['token'], 1n)
    client.setQueryData(['grant', '1'], {
      registeredAt: REGISTERED_AT,
      transactionHash: '0x1234567890abcdef',
    })
    tokenRead.mockRejectedValueOnce(new Error('offline'))
    scan.mockClear().mockImplementationOnce(() => new Promise<null>(() => {}))
    render(
      <QueryClientProvider client={client}>
        <ExpiryWithRegistrationData name="native.eth" protocolVersion="ENSv2" />
      </QueryClientProvider>,
    )
    await waitFor(() => expect(scan).toHaveBeenCalledWith(undefined))
    expect(screen.getByText('Registered')).toBeVisible()
  })
  it.each([60000, 0])(
    'keeps a verified grant visible when navigating with the same lease (freshness %s)',
    async (staleTime) => {
      const client = createTestQueryClient()
      client.setQueryDefaults(['token'], { staleTime })
      client.setQueryDefaults(['grant'], { staleTime: 60000 })
      client.setQueryData(['token'], 1n)
      client.setQueryData(['grant', '1'], {
        registeredAt: REGISTERED_AT,
        transactionHash: '0x1234567890abcdef',
      })
      tokenRead.mockClear().mockImplementation(() => new Promise(() => {}))
      const page = () =>
        render(
          <QueryClientProvider client={client}>
            <ExpiryWithRegistrationData
              name="native.eth"
              protocolVersion="ENSv2"
            />
          </QueryClientProvider>,
        )
      const overview = page()
      expect(await screen.findByText('Registered')).toBeVisible()
      overview.unmount()
      page()
      expect(screen.getByText('Registered')).toBeVisible()
      expect(tokenRead).toHaveBeenCalledTimes(staleTime === 0 ? 1 : 0)
    },
  )
  it.each([2n, undefined])(
    'waits for token refresh and ignores the prior token when the result is %s',
    async (id) => {
      const client = createTestQueryClient()
      client.setQueryData(['token'], 1n)
      let finish = () => {}
      scan.mockClear()
      tokenRead.mockReturnValueOnce(
        new Promise<bigint>((resolve, reject) => {
          finish = () =>
            id === undefined ? reject(new Error('offline')) : resolve(id)
        }),
      )
      render(
        <QueryClientProvider client={client}>
          <ExpiryWithRegistrationData
            name="native.eth"
            protocolVersion="ENSv2"
          />
        </QueryClientProvider>,
      )
      await waitFor(() =>
        expect(client.getQueryState(['token'])?.fetchStatus).toBe('fetching'),
      )
      expect(scan).not.toHaveBeenCalled()
      finish()
      await waitFor(() => expect(scan).toHaveBeenCalledWith(id?.toString()))
      expect(scan).toHaveBeenCalledOnce()
    },
  )
  it('preserves the previous V1 grace end for display after a failed refresh', async () => {
    const client = createTestQueryClient()
    const key = ['v1Expiry']
    const expiry = Math.floor(Date.now() / 1000) - 100
    client.setQueryData(key, {
      expiry: BigInt(expiry),
      gracePeriod: 86400,
      status: 'gracePeriod',
    })
    const { result } = renderHook(
      () => useGraceStatus({ name: 'legacy.eth', protocolVersion: 'ENSv1' }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    )
    await act(() => client.refetchQueries({ queryKey: key }))
    await waitFor(() => expect(result.current.error).toBeInstanceOf(Error))
    expect(result.current.cachedGraceEndDate).toEqual(
      new Date((expiry + 86400) * 1000),
    )
    expect(result.current.isInGrace).toBe(false)
  })
  it('does not use a failed lease refresh for ownership or extension decisions', async () => {
    const client = createTestQueryClient()
    const name = 'unread.eth'
    const key = ['registrationData', name]
    const now = Math.floor(Date.now() / 1000)
    client.setQueryData(key, { expiry: now - 100, graceEnd: now + 86400 })
    const { result } = renderHook(
      () => ({
        grace: useGraceStatus({ name, protocolVersion: 'ENSv2' }),
        parent: useFirstToExpire([name]),
      }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    )
    expect(result.current.grace.isInGrace).toBe(true)
    expect(result.current.parent.firstToExpire?.name).toBe(name)
    await act(() => client.refetchQueries({ queryKey: key }))
    await waitFor(() =>
      expect(result.current.grace.error).toBeInstanceOf(Error),
    )
    expect(result.current.grace.isExpired).toBe(false)
    expect(result.current.grace.isInGrace).toBe(false)
    expect(result.current.grace.cachedGraceEndDate).toEqual(
      new Date((now + 86400) * 1000),
    )
    expect(result.current.parent.firstToExpire).toBeNull()
  })
  it('keeps the grace end from the last successful detail on a failed refresh', async () => {
    const client = createTestQueryClient()
    const key = ['registrationData', 'unread.eth']
    const now = Math.floor(Date.now() / 1000)
    client.setQueryData(key, {
      expiry: now - 100,
      registeredAt: REGISTERED_AT,
      graceEnd: now + 86400,
    })
    const view = (
      <QueryClientProvider client={client}>
        <ExpiryWithRegistrationData name="unread.eth" protocolVersion="ENSv2" />
      </QueryClientProvider>
    )
    const { rerender } = render(view)
    await act(() => client.refetchQueries({ queryKey: key }))
    rerender(
      <QueryClientProvider client={client}>
        <ExpiryWithRegistrationData name="unread.eth" protocolVersion="ENSv2" />
      </QueryClientProvider>,
    )
    expect(screen.getByText('Grace ends')).toBeInTheDocument()
  })
  it.each(['unread.eth', 'beep.unread.eth'])(
    'retains the last expiry on refresh failure for %s',
    async (name) => {
      const client = createTestQueryClient()
      const key = ['registrationData', 'unread.eth']
      client.setQueryData(key, {
        expiry: PARENT_EXPIRY,
        registeredAt: REGISTERED_AT,
        graceEnd: null,
      })
      render(
        <QueryClientProvider client={client}>
          <ExpiryWithRegistrationData name={name} protocolVersion="ENSv2" />
        </QueryClientProvider>,
      )
      await act(() => client.refetchQueries({ queryKey: key }))
      await waitFor(() =>
        expect(client.getQueryState(key)?.status).toBe('error'),
      )
      expect(rowText('Expires')).toMatch(/2030/)
      expect(screen.getByText('Registered')).toBeInTheDocument()
    },
  )
  it('shows the parent’s date, naming it, when it comes before the subname’s own', async () => {
    renderExpiry('beep.parent.eth')

    expect(await screen.findByText('Expires')).toBeInTheDocument()
    expect(rowText('Expires')).toMatch(/2030.* · Expires with parent\.eth$/)
    expect(rowText('Expires')).not.toMatch(/2034/)
  })

  it('shows the parent’s date for a subname with no expiry of its own', async () => {
    renderExpiry('right.parent.eth')

    expect(await screen.findByText('Expires')).toBeInTheDocument()
    expect(rowText('Expires')).toMatch(/2030.* · Expires with parent\.eth$/)
  })

  it('shows a name’s own expiry alone when no name above sets it', async () => {
    renderExpiry('parent.eth')

    expect(await screen.findByText('Expires')).toBeInTheDocument()
    expect(rowText('Expires')).toMatch(/2030/)
    expect(rowText('Expires')).not.toMatch(/Expires with/)
  })

  it('says the subname expires with its parent when a name above couldn’t be read', async () => {
    renderExpiry('sub.unread.eth')

    expect(await screen.findByText('Expires')).toBeInTheDocument()
    expect(rowText('Expires')).toMatch(/Expires with parent$/)
  })

  it('shows the registration while a name above is still loading', async () => {
    renderExpiry('sub.slow.eth')

    expect(await screen.findByText('Registered')).toBeInTheDocument()
    expect(rowText('Expires')).toMatch(/Loading$/)
  })

  it('leaves an ENSv1 subname, which outlives its parent’s lease, without the row', async () => {
    renderExpiry('v1.parent.eth', 'ENSv1')

    expect(await screen.findByText('Registered')).toBeInTheDocument()
    expect(screen.queryByText('Expires')).toBeNull()
  })
})
