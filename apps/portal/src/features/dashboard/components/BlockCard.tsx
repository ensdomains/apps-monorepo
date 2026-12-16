import { createLink } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { forwardRef, type ReactNode, type SVGProps } from 'react'
import { cn } from '@/lib/utils'

type DataBlockCardOwnProps = {
  icon: React.ComponentType<SVGProps<SVGSVGElement> & { className?: string }>
  label: string
  value: ReactNode
}

const DataBlockCardBase = forwardRef<
  HTMLAnchorElement,
  React.ComponentPropsWithoutRef<'a'> & DataBlockCardOwnProps
>(({ icon: Icon, label, value, className, ...props }, ref) => (
  <a
    ref={ref}
    {...props}
    className={cn(
      'group flex h-20 max-w-[300px] items-center gap-3 rounded-lg border border-secondary bg-background p-4 transition-colors hover:bg-sidebar',
      className,
    )}
  >
    <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
        <Icon className="size-4 shrink-0" />
        <span className="truncate text-base">{label}</span>
      </div>
      <span className="shrink-0 font-medium text-foreground text-h3 leading-7">
        {value}
      </span>
    </div>
    <div className="flex h-11.75 w-6 shrink-0 items-center justify-center rounded-xs bg-sidebar transition-colors group-hover:bg-card">
      <ChevronRight className="size-4 text-muted-foreground/40 transition-colors group-hover:text-muted-foreground" />
    </div>
  </a>
))
DataBlockCardBase.displayName = 'DataBlockCardBase'

export const DataBlockCard = createLink(DataBlockCardBase)

export const DataBlockCardError = ({
  icon: Icon,
  message,
}: {
  icon: React.ComponentType<SVGProps<SVGSVGElement> & { className?: string }>
  message: string
}) => (
  <div className="flex h-20 max-w-[300px] items-center gap-2 rounded-lg border border-secondary bg-background p-4 text-muted-foreground">
    <Icon className="size-4 shrink-0" />
    <span className="text-p">{message}</span>
  </div>
)

export const BlockCard = ({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) => (
  <div
    className={cn(
      'flex min-h-20 w-full items-center gap-4 rounded-lg border border-secondary bg-background p-4',
      className,
    )}
  >
    {children}
  </div>
)
