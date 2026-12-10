import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { MobileHeader } from './MobileHeader'
import { SidebarBrandHeader } from './SidebarBrandHeader'
import { Sidebar, SidebarProvider } from './ui/sidebar'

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
  useIsMobile: () => true,
}))

vi.mock('@/features/dashboard/components/HomeSearchInput', () => ({
  HomeSearchInput: () => null,
}))

const renderMobileNav = () =>
  render(
    <SidebarProvider>
      <MobileHeader />
      <Sidebar>
        <SidebarBrandHeader />
      </Sidebar>
    </SidebarProvider>,
  )

describe('MobileHeader', () => {
  it('opens the navigation from the menu button and closes it from the X', async () => {
    const user = userEvent.setup()
    renderMobileNav()
    const menu = screen.getByRole('button', { name: 'Open navigation' })
    expect(menu).toHaveAttribute('aria-expanded', 'false')

    await user.click(menu)
    expect(screen.queryByRole('dialog')).toBeInTheDocument()
    expect(menu).toHaveAttribute('aria-expanded', 'true')

    await user.click(screen.getByRole('button', { name: 'Close navigation' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('reaches the X from the keyboard once the navigation is open', async () => {
    const user = userEvent.setup()
    renderMobileNav()
    screen.getByRole('button', { name: 'Open navigation' }).focus()

    await user.keyboard('{Enter}')
    await user.tab()
    expect(
      screen.getByRole('button', { name: 'Close navigation' }),
    ).toHaveFocus()

    await user.keyboard('{Enter}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
