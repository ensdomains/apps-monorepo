import { memo } from 'react'
import type { ImportedProps } from './shared'

type CardProps = { readonly title: string }
export const Card = ({ title }: CardProps) => <h2>{title}</h2>

type OtherProps = { readonly title: string }
export const Box = ({ title }: OtherProps) => <div>{title}</div> // expect: props-types

interface Props {
  readonly title: string
}
export const Bare = ({ title }: Props) => <div>{title}</div> // expect: props-types

interface PanelBodyProps {
  readonly title: string
}
export function Panel({ title }: PanelBodyProps) { // expect: props-types
  return <section>{title}</section>
}

// The memo-wrapped export carries the props type's base name.
type RowProps = { readonly title: string }
const RowInner = ({ title }: RowProps) => <li>{title}</li>
export const Row = memo(RowInner)

// One props type shared by two layouts of one card.
type LayoutProps = { readonly title: string }
export const Wide = ({ title }: LayoutProps) => <div>{title}</div>
export const Narrow = ({ title }: LayoutProps) => <span>{title}</span>

// A props type another type builds on.
type BadgeProps = { readonly title: string }
type PillProps = BadgeProps & { readonly count: number }
export const Pill = ({ title, count }: PillProps) => <span>{title}{count}</span>
export const Dot = ({ title }: BadgeProps) => <span>{title}</span>

// Declared in another file, or a qualified library type: left alone.
export const Imported = ({ title }: ImportedProps) => <div>{title}</div>
declare namespace Primitive {
  type RootProps = { readonly title: string }
}
export const Root = ({ title }: Primitive.RootProps) => <div>{title}</div>

export const Inline = ({ title, count, isOpen }: { // expect: props-types
  readonly title: string
  readonly count: number
  readonly isOpen: boolean
}) => <div>{title}{count}{String(isOpen)}</div>

export const WrappedInline = ({ title, count, isOpen }: Readonly<{ // expect: props-types
  title: string
  count: number
  isOpen: boolean
}>) => <div>{title}{count}{String(isOpen)}</div>

export const TwoInline = ({ title, count }: { readonly title: string; readonly count: number }) => (
  <div>{title}{count}</div>
)

export const formatTitle = ({ title, count, isOpen }: { readonly title: string; readonly count: number; readonly isOpen: boolean }) =>
  `${title}${count}${String(isOpen)}`
