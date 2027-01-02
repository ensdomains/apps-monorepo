import { type ComponentProps, lazy, Suspense } from 'react'

const ChoosePrimaryNameDialog = lazy(async () => ({
  default: (
    await import('@/features/dashboard/components/ChoosePrimaryNameDialog')
  ).ChoosePrimaryNameDialog,
}))

export const AccountNameChooser = (
  props: ComponentProps<typeof ChoosePrimaryNameDialog>,
) => {
  // Keep the dialog mounted after first use so its close animation and autofocus can finish.
  if (props.open === undefined) return null
  return (
    <Suspense fallback={null}>
      <ChoosePrimaryNameDialog {...props} />
    </Suspense>
  )
}
