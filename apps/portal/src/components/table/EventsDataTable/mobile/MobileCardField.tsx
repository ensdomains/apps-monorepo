import type { ReactNode } from 'react'

interface MobileCardFieldProps {
  label: string
  children: ReactNode
}

export const MobileCardField = ({ label, children }: MobileCardFieldProps) => {
  return (
    <>
      <div className="font-medium text-base">{label}</div>
      <div className="text-p">{children}</div>
    </>
  )
}
