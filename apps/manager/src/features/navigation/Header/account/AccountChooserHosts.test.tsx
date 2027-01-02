import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import type { ComponentProps, ReactNode } from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog'
import type { ChoosePrimaryNameDialog } from '@/features/dashboard/components/ChoosePrimaryNameDialog'
import { render } from '@/utils/test-utils'
import { DesktopAccountSection } from './DesktopAccountSection'
import { MobileAccountDrawer } from './MobileAccountDrawer'

// Keep both real hosts, AccountContent/NavSection, Base UI popover, Vaul drawer,
// and Radix dialog focus scopes. Replace wallet/transaction IO and chooser body,
// not the hosts' scheduling, overlay lifetime, trigger refs or autofocus events.
vi.mock('@/features/wallet/hooks/useConnectedReverseName', () => ({
  useConnectedReverseName: () => ({ data: null, isSuccess: true }),
}))
vi.mock('@ens-apps/utils/posthog/useFeatureFlags', () => ({
  useFeatureFlagEnabled: () => false,
}))
vi.mock('./AccountTriggerContent', () => ({
  AccountTriggerContent: () => <span>Account</span>,
}))
vi.mock('../notifications/UnreadBadge', () => ({ UnreadDot: () => null }))
vi.mock('../notifications/NotificationsMenuItem', () => ({
  NotificationsMenuItem: () => null,
}))
vi.mock('./WalletSection', () => ({ WalletSection: () => null }))
vi.mock('./LanguageSection', () => ({ LanguageSection: () => null }))
const trackChooser = vi.hoisted(() => vi.fn())
const chooserModule = {
  ChoosePrimaryNameDialog: ({
    open,
    onOpenChange,
    onCloseAutoFocus,
  }: ComponentProps<typeof ChoosePrimaryNameDialog>) => {
    trackChooser()
    return (
      <Dialog onOpenChange={onOpenChange} open={open}>
        <DialogContent
          aria-describedby={undefined}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <DialogTitle>Choose Primary Name</DialogTitle>
          <DialogClose>Cancel chooser</DialogClose>
        </DialogContent>
      </Dialog>
    )
  },
}

const loadChooser = vi.fn(async () => chooserModule)
beforeEach(() => {
  loadChooser.mockReset()
  vi.doMock(
    '@/features/dashboard/components/ChoosePrimaryNameDialog',
    loadChooser,
  )
})

const renderHost = async (surface: ReactNode) => {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => surface }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  return render(<RouterProvider router={router} />)
}

afterEach(() => {
  vi.doUnmock('@/features/dashboard/components/ChoosePrimaryNameDialog')
  cleanup()
  vi.restoreAllMocks()
})

describe.each([
  { host: 'desktop popover', Host: DesktopAccountSection },
  { host: 'mobile drawer', Host: MobileAccountDrawer },
] as const)('$host chooser handoff', ({ Host }) => {
  it.each(['resolves', 'rejects'])(
    'keeps focus in the reopened menu when the chooser import %s',
    async (outcome) => {
      const report = vi.spyOn(toast, 'error').mockReturnValue('error')
      let finish: () => void = () => {
        throw new Error('Chooser download did not start')
      }
      loadChooser.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finish = () =>
              outcome === 'resolves'
                ? resolve(chooserModule)
                : reject(new Error('Chunk unavailable'))
          }),
      )
      await renderHost(<Host />)
      const trigger = screen.getByRole('button', { name: 'Account' })
      fireEvent.click(trigger)
      const action = await screen.findByRole('button', {
        name: 'Primary Name Profile',
      })
      const overlay = action.closest('[role="dialog"]')
      fireEvent.click(action)
      if (overlay)
        fireEvent.animationEnd(overlay, {
          animationName: getComputedStyle(overlay).animationName,
        })
      await waitFor(() => expect(action).not.toBeInTheDocument())
      await waitFor(() => expect(loadChooser).toHaveBeenCalled())
      fireEvent.click(trigger)
      const reopened = await screen.findByRole('button', {
        name: 'Primary Name Profile',
      })
      reopened.focus()
      await act(async () => {
        finish()
        await vi.dynamicImportSettled()
      })
      expect(reopened).toBeVisible()
      expect(reopened).toHaveFocus()
      expect(report).not.toHaveBeenCalled()
      expect(trigger).toHaveAttribute('aria-expanded', 'true')
      expect(
        screen.queryByRole('dialog', { name: 'Choose Primary Name' }),
      ).toBeNull()
    },
  )

  it('reports a failed chooser download without replacing the page', async () => {
    const report = vi.spyOn(toast, 'error').mockReturnValue('error')
    loadChooser.mockRejectedValueOnce(new Error('Chunk unavailable'))
    await renderHost(<Host />)
    const trigger = screen.getByRole('button', { name: 'Account' })
    fireEvent.click(trigger)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Primary Name Profile' }),
    )
    await waitFor(() => expect(report).toHaveBeenCalledOnce())
    expect(trigger).toBeInTheDocument()
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('leaves the chooser unmounted until requested', async () => {
    trackChooser.mockClear()
    await renderHost(<Host />)
    fireEvent.click(screen.getByRole('button', { name: 'Account' }))
    await screen.findByRole('button', { name: 'Primary Name Profile' })
    expect(trackChooser).not.toHaveBeenCalled()
  })

  it.each(['Escape', 'Cancel'] as const)(
    'survives menu dismissal, then restores its account trigger on %s',
    async (closeMethod) => {
      await renderHost(<Host />)
      const trigger = screen.getByRole('button', { name: 'Account' })
      trigger.focus()
      fireEvent.click(trigger)
      const action = await screen.findByRole('button', {
        name: 'Primary Name Profile',
      })
      action.focus()
      const accountOverlay = action.closest('[role="dialog"]')

      // Hold only the host's next frame; the actual overlay libraries remain
      // free to finish dismissing. Opening synchronously must fail this check.
      let handoffFrame: FrameRequestCallback | undefined
      vi.spyOn(window, 'requestAnimationFrame').mockImplementationOnce(
        (callback) => {
          handoffFrame = callback
          return -1
        },
      )
      fireEvent.click(action)
      expect(
        screen.queryByRole('dialog', { name: 'Choose Primary Name' }),
      ).not.toBeInTheDocument()
      expect(trigger).toHaveAttribute('aria-expanded', 'false')
      // Happy DOM does not finish Vaul's CSS exit animation. Deliver its real
      // animation-end event so Radix Presence can unmount the closed drawer.
      if (accountOverlay) {
        fireEvent.animationEnd(accountOverlay, {
          animationName: getComputedStyle(accountOverlay).animationName,
        })
      }
      await waitFor(() => expect(action).not.toBeInTheDocument())
      expect(handoffFrame).toBeDefined()
      if (!handoffFrame)
        throw new Error('Host did not schedule the chooser handoff')
      const frame = handoffFrame
      await act(async () => frame(performance.now()))

      const chooser = await screen.findByRole('dialog', {
        name: 'Choose Primary Name',
      })
      const cancel = within(chooser).getByRole('button', {
        name: 'Cancel chooser',
      })
      await waitFor(() => expect(cancel).toHaveFocus())
      expect(action).not.toBeInTheDocument()
      expect(trigger).toHaveAttribute('aria-expanded', 'false')
      expect(chooser).toBeVisible()

      if (closeMethod === 'Escape') {
        fireEvent.keyDown(cancel, { key: 'Escape', code: 'Escape' })
      } else {
        fireEvent.click(cancel)
      }
      await waitFor(() => expect(chooser).not.toBeInTheDocument())
      await waitFor(() => expect(trigger).toHaveFocus())
      // The same surviving trigger must remain usable after the handoff.
      fireEvent.click(trigger)
      expect(
        await screen.findByRole('button', { name: 'Primary Name Profile' }),
      ).toBeVisible()
    },
  )
})
