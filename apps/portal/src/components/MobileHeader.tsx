import { Link } from '@tanstack/react-router'
import { MenuIcon, XIcon } from 'lucide-react'
import { LogoSVG } from '@/assets/logo'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import { useSidebar } from './ui/sidebar'

/**
 * `top` for sticky page headers so they pin below the mobile header (h-14,
 * itself below the notice bar) instead of under it. From `md` up there is no
 * mobile header, so they pin to the top.
 */
export const STICKY_BELOW_MOBILE_HEADER_CLASS =
  'top-[calc(var(--notice-bar-h)+--spacing(14))] md:top-0'

// over the header's menu button: h-14 with its border, px-4, size-9
const OVER_MENU_BUTTON_CLASS =
  'absolute top-[calc(var(--notice-bar-h)+(--spacing(14)-1px-(--spacing(9)))/2)] left-[calc(100vw-var(--removed-body-scroll-bar-size,0px)-(--spacing(13)))] size-9'

export const MobileHeader = () => {
  const { openMobile, setOpenMobile } = useSidebar()

  return (
    <header className="md:hidden flex items-center justify-between px-4 h-14 border-b border-border sticky top-(--notice-bar-h) z-10 bg-background">
      <Link to="/">
        <LogoSVG width={35} height={40} className="text-foreground" />
      </Link>
      <Button
        variant="secondary"
        size="icon"
        className="size-9 text-muted-foreground hover:text-foreground"
        aria-expanded={openMobile}
        onClick={() => setOpenMobile(true)}
      >
        <MenuIcon className="size-4" />
        <span className="sr-only">Open navigation</span>
      </Button>
    </header>
  )
}

/** The open nav sheet's X, drawn over the header's menu button so the two read as one toggle. */
export const MobileNavCloseButton = () => {
  const { setOpenMobile } = useSidebar()

  return (
    <Button
      variant="secondary"
      size="icon"
      className={cn(
        OVER_MENU_BUTTON_CLASS,
        'text-muted-foreground hover:text-foreground',
        // cancels the sheet's slide so the X stays over the menu button
        'animate-in slide-in-from-right-(length:--sidebar-width) duration-500 ease-in-out in-data-[state=closed]:animate-out in-data-[state=closed]:slide-out-to-right-(length:--sidebar-width) in-data-[state=closed]:duration-300',
      )}
      onClick={() => setOpenMobile(false)}
    >
      <XIcon className="size-4" />
      <span className="sr-only">Close navigation</span>
    </Button>
  )
}
