import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export const InfoCard = ({
  title,
  children,
  className,
}: {
  title: string
  children: ReactNode
  className?: string
}) => (
  <div className={cn('overflow-hidden rounded-sm bg-background', className)}>
    <div data-slot="info-card-title" className="px-6 py-3">
      <span className="text-caps text-foreground leading-none">{title}</span>
    </div>
    <div>{children}</div>
  </div>
)

export const InfoRow = ({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) => (
  <div
    data-slot="info-row"
    className="flex min-h-10 flex-col gap-2 px-6 text-default-text sm:flex-row sm:items-center sm:gap-4"
  >
    <span className="w-28 shrink-0 whitespace-nowrap text-base">{label}</span>
    <div className="min-w-0 flex-1">{children}</div>
  </div>
)
