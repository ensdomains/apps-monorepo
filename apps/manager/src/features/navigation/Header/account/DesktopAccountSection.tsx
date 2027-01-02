import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/base-ui/popover'
import { cn } from '@/lib/utils'
import { UnreadDot } from '../notifications/UnreadBadge'
import { floatingWrapperClassName } from '../shared/FloatingWrapper'
import { AccountContent } from './AccountContent'
import { AccountTriggerContent } from './AccountTriggerContent'
import { useAccountNameChooser } from './useAccountNameChooser'

export const DesktopAccountSection = () => {
  const { triggerRef, open, onOpenChange, onChoosePrimaryName, dialog } =
    useAccountNameChooser()

  return (
    <>
      <Popover onOpenChange={onOpenChange} open={open}>
        <PopoverTrigger
          className={cn(floatingWrapperClassName, 'group relative')}
          ref={triggerRef}
        >
          <AccountTriggerContent />
          <UnreadDot className="-ml-2 self-start" />
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="w-69.5 max-w-(--available-width) bg-white p-3"
          positionMethod="fixed"
          sideOffset={4}
        >
          <AccountContent
            onAction={() => onOpenChange(false)}
            onChoosePrimaryName={onChoosePrimaryName}
          />
        </PopoverContent>
      </Popover>
      {dialog}
    </>
  )
}
