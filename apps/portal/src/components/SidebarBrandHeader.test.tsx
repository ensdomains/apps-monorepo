import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useIsMobile } from '@/hooks/use-mobile'
import { SidebarBrandHeader } from './SidebarBrandHeader'
import { SidebarProvider } from './ui/sidebar'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    children,
  }: {
    readonly to: string
    readonly children: React.ReactNode
  }) => <a href={to}>{children}</a>,
}))

vi.mock('@/hooks/use-mobile', () => ({
  useIsMobile: vi.fn(),
}))

vi.mock('@/features/dashboard/components/HomeSearchInput', () => ({
  HomeSearchInput: () => null,
}))

describe('SidebarBrandHeader', () => {
  it.each([
    { layout: 'desktop', isMobile: false, toggles: 1 },
    { layout: 'mobile', isMobile: true, toggles: 0 },
  ])(
    'keeps the collapse toggle next to search on desktop only ($layout)',
    ({ isMobile, toggles }) => {
      vi.mocked(useIsMobile).mockReturnValue(isMobile)
      render(
        <SidebarProvider>
          <SidebarBrandHeader />
        </SidebarProvider>,
      )
      expect(
        screen.queryAllByRole('button', { name: /toggle sidebar/i }),
      ).toHaveLength(toggles)
    },
  )
})
