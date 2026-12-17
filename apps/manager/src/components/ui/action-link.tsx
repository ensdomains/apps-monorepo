import { createLink } from '@tanstack/react-router'
import type { ComponentProps } from 'react'

// An unstyled router link for actionButtonVariants; it passes its ref on so tooltips can anchor to it
const BaseActionLink = ({ ref, ...props }: ComponentProps<'a'>) => (
  <a ref={ref} {...props} />
)

export const ActionLink = createLink(BaseActionLink)
