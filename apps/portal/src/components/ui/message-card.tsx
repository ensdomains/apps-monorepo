import { cva, type VariantProps } from 'class-variance-authority'
import type * as React from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

const messageCardVariants = cva(
  'relative mx-auto my-4 flex w-full max-w-lg items-start gap-3 rounded-xl p-6 dark:ring-1 dark:ring-current dark:ring-inset',
  {
    variants: {
      variant: {
        // The dark hover tint suits the neutral button only; the coloured
        // variants below carry their own hover.
        primary:
          'bg-neutral-2 text-foreground **:data-[slot=button]:dark:hover:bg-white/10',
        success: 'bg-message-success-fill text-message-success-text',
        danger: 'bg-message-danger-fill text-message-danger-text',
        warning: 'bg-message-warning-fill text-message-warning-text',
      },
    },
    defaultVariants: {
      variant: 'primary',
    },
  },
)

export type MessageCardVariant = NonNullable<
  VariantProps<typeof messageCardVariants>['variant']
>

const messageButtonClass: Record<MessageCardVariant, string> = {
  primary: '',
  success:
    'bg-message-success-text text-message-success-fill hover:bg-message-success-text/90',
  danger:
    'bg-message-danger-text text-message-danger-fill hover:bg-message-danger-text/90',
  warning:
    'bg-message-warning-text text-message-warning-fill hover:bg-message-warning-text/90',
}

export type MessageCardProps = {
  icon: React.ReactNode
  title: string
  titleClassName?: string
  description: React.ReactNode
  descriptionClassName?: string
  variant?: MessageCardVariant
  badge?: string
  actionButton?: {
    label: string
    onClick?: () => void
    href?: string
    /** Opens link in a new tab */
    external?: boolean
    variant?: React.ComponentProps<typeof Button>['variant']
  }
  className?: string
}

export function MessageCard({
  icon,
  title,
  titleClassName,
  description,
  descriptionClassName,
  variant = 'primary',
  badge,
  actionButton,
  className,
}: MessageCardProps) {
  return (
    <div
      data-slot="message-card"
      className={cn(messageCardVariants({ variant }), className)}
    >
      {badge && (
        <Badge variant="outline" className="absolute top-4 right-4 text-small">
          {badge}
        </Badge>
      )}

      <div
        data-slot="icon"
        className="mt-[3px] flex shrink-0 items-center justify-center"
      >
        {icon}
      </div>

      <div className="flex min-w-0 flex-1 flex-col items-start gap-4">
        <h2
          data-slot="title"
          className={cn(
            'wrap-anywhere max-w-full font-normal font-serif text-3xl leading-none tracking-[-0.02em]',
            titleClassName,
          )}
        >
          {title}
        </h2>

        {description && (
          <div
            data-slot="description"
            className={cn(
              'wrap-break-word overflow-wrap-anywhere max-w-full whitespace-normal text-p',
              descriptionClassName,
            )}
          >
            {description}
          </div>
        )}

        {actionButton && (
          <Button
            variant={actionButton.variant || 'default'}
            className={cn(!actionButton.variant && messageButtonClass[variant])}
            onClick={actionButton.onClick}
            asChild={!!actionButton.href}
          >
            {actionButton.href ? (
              <a
                href={actionButton.href}
                {...(actionButton.external && {
                  target: '_blank',
                  rel: 'noopener noreferrer',
                })}
              >
                {actionButton.label}
              </a>
            ) : (
              actionButton.label
            )}
          </Button>
        )}
      </div>
    </div>
  )
}
