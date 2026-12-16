import { ThreeDotsLoadingIcon } from '@/assets/icons'

interface LoadingMessageProps {
  title?: string
  description?: React.ReactNode
}

export function LoadingMessage({
  title = 'Surfacing everything you need.',
  description,
}: LoadingMessageProps) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 p-6 text-center">
      <ThreeDotsLoadingIcon className="size-9" />
      <h2 className="font-[350] font-serif text-foreground text-h2 leading-[1.35]">
        {title}
      </h2>
      {description && (
        <div className="max-w-md text-foreground text-p leading-relaxed">
          {description}
        </div>
      )}
    </div>
  )
}
