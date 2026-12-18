import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { createTestWrapper } from '@/test-utils'
import type { AddressNameItem } from '@/utils/names/addressNames'
import { NameList } from './NameList'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}))

vi.mock('@/features/profile/components/NameAvatar', () => ({
  NameAvatar: () => <span data-testid="avatar" />,
}))

const namesRef = vi.hoisted(() => ({
  current: [] as readonly AddressNameItem[],
}))

vi.mock('../hooks/useAddressNames', () => ({
  getAddressNamesQueryOptions: () => ({
    queryKey: ['address-names-mock'],
    queryFn: () => namesRef.current,
  }),
}))

vi.mock('../hooks/useAddressRoleCounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useAddressRoleCounts')>()),
  getAddressRoleCountsQueryOptions: () => ({
    queryKey: ['address-role-counts-mock'],
    queryFn: () => new Map<string, number>(),
  }),
}))

const item = (name: string): AddressNameItem => ({
  name,
  expiryDate: new Date('2030-01-01T00:00:00Z'),
  graceEndDate: null,
  status: 'active',
  relations: ['owner'],
  protocolVersion: 'ENSv2',
})

describe('NameList', () => {
  it('counts assigned names in the full-list link, as the full list shows them', async () => {
    namesRef.current = [
      item('own.eth'),
      item('a.own.eth'),
      item('b.own.eth'),
      item('c.own.eth'),
      item('mini.stranger.eth'),
    ]
    render(
      <NameList
        address="0x0000000000000000000000000000000000000001"
        limit={3}
      />,
      { wrapper: createTestWrapper() },
    )

    expect(
      await screen.findByRole('link', { name: /go to full list/i }),
    ).toHaveTextContent('Go to full list (5)')
    expect(screen.queryByText('mini.stranger.eth')).not.toBeInTheDocument()
  })
})
