import * as Drawer from '@/components/ui/drawer'
import { AccountContent } from './AccountContent'
import { AccountTriggerButton } from './AccountTriggerButton'
import { useAccountNameChooser } from './useAccountNameChooser'

export const MobileAccountDrawer = () => {
  const { triggerRef, open, onOpenChange, onChoosePrimaryName, dialog } =
    useAccountNameChooser()

  return (
    <>
      <Drawer.Drawer onOpenChange={onOpenChange} open={open}>
        <Drawer.DrawerTrigger asChild>
          <AccountTriggerButton
            className="min-w-0 max-w-[190px]"
            ref={triggerRef}
          />
        </Drawer.DrawerTrigger>
        <Drawer.DrawerContent className="space-y-8 px-4.5 pb-14">
          <AccountContent
            onAction={() => onOpenChange(false)}
            onChoosePrimaryName={onChoosePrimaryName}
          />
        </Drawer.DrawerContent>
      </Drawer.Drawer>
      {dialog}
    </>
  )
}
