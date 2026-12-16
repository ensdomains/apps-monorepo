import { ThreeDotsLoadingIcon } from '@/assets/icons'

interface LoadingSpinnerProps {
  title?: string
}

export const LoadingSpinner = ({ title }: LoadingSpinnerProps) => {
  return (
    <div className="flex flex-row items-center justify-start gap-4 p-8 text-muted-foreground">
      <ThreeDotsLoadingIcon className="size-6" />
      {title && (
        <p className="font-medium text-muted-foreground text-p">{title}</p>
      )}
    </div>
  )
}
