import { cn } from '@/lib/utils'

// Copy / link-out icons stay visible on touch and below lg; on desktop fine
// pointers they appear on hover or focus-within of the card. Dense record grids
// make a always-on icon per tile repetitive; revealing on hover teaches that
// the tile itself is the action (copy or open).
const profileCardActionIconHoverClassName =
  'lg:pointer-fine:opacity-0 lg:pointer-fine:group-hover:opacity-100 lg:pointer-fine:group-focus-within:opacity-100'

export const profileCardCopyIconClassName = `ml-0 shrink-0 text-ens-quartz-400 lg:text-ens-quartz-700 ${profileCardActionIconHoverClassName}`

// Material arrow_outward from the profile frame: 24px, light weight, quartz-900.
export const profileCardArrowClassName = `ms-opsz-24 ms-wght-280 shrink-0 text-[24px] leading-5 tracking-[0.2px] text-ens-quartz-900 ${profileCardActionIconHoverClassName}`

export const profileRecordGridClassName =
  'grid grid-cols-2 gap-3 lg:grid-cols-3 lg:gap-6'

// A leftover card in the two-column mobile grid spans the row and sits beside its icon.
export const profileRecordGridItemClassName = (index: number, count: number) =>
  index === count - 1 && count % 2 === 1
    ? 'col-span-2 self-start lg:col-span-1 lg:self-stretch'
    : undefined

export const profileFieldLabelClassName =
  'font-sans text-ens-quartz-500 text-[11px] leading-[16.5px] tracking-[-0.121px] lg:text-xs lg:leading-4.5 lg:tracking-[-0.132px]'
export const profileFieldValueClassName =
  'font-sans text-ens-quartz-500 text-[13px] leading-[19.5px] tracking-[-0.143px] lg:text-sm lg:text-ens-quartz-700 lg:leading-6 lg:tracking-[-0.154px]'

// Figma "Shadow/Card" chrome shared by every profile tile; the 0.25px hairline is the frame's value.
export const profileTileClassName =
  'rounded-xl border-[0.25px] border-ens-quartz-300 shadow-profile-tile'

const profileCardClassName =
  'border-[0.25px] border-transparent bg-transparent shadow-none'

const sectionTitleClassName =
  'font-sans text-base text-ens-quartz-900 leading-normal'

export const ProfileCard = ({
  children,
  className = '',
  title,
}: {
  readonly children: React.ReactNode
  readonly className?: string
  readonly title: React.ReactNode
}) => (
  <section
    className={cn(
      profileCardClassName,
      'px-5 py-6 lg:px-8 lg:pt-8 lg:pb-6',
      className,
    )}
  >
    <h2 className={sectionTitleClassName}>{title}</h2>
    <div className="mt-3">{children}</div>
  </section>
)
