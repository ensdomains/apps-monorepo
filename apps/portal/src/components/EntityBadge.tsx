import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CircleHelp } from 'lucide-react'
import {
  type MouseEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react'
import { match } from 'ts-pattern'
import type { Address } from 'viem'
import { zeroAddress } from 'viem'
import {
  ChipLinkIcon,
  ChipNameIcon,
  ChipWalletIcon,
  HubIcon,
  ResolverIcon,
} from '@/assets/icons'
import { useAddressHighlight } from '@/components/AddressHighlight'
import {
  EntityActionCopy,
  entityActionVariants,
} from '@/components/EntityAction'
import { resolveEntityChipsTap } from '@/components/entityChipsTap'
import { NameAvatar } from '@/features/profile/components/NameAvatar'
import { getSupportsInterfacesQueryOptions } from '@/hooks/useSupportsInterfaces'
import { CONTRACT_DOCS } from '@/lib/constants/contractDocs'
import { RESOLVER_INTERFACE_IDS } from '@/lib/constants/resolverInterfaceIds'
import { cn } from '@/lib/utils'
import { getEnsContractName } from '@/utils/ens/ensContractNames'
import { truncateAddress } from '@/utils/formatting/truncateAddress'

export type EntityVariant = 'name' | 'address' | 'contract' | 'tx' | 'default'

// Combined (bg + text) — used for the standalone pill (no chips attached).
const variantClass: Record<EntityVariant, string> = {
  name: 'bg-accent-fill dark:bg-entity-bg text-accent-text',
  address: 'bg-success-fill dark:bg-entity-bg text-success-text',
  contract: 'bg-danger-fill dark:bg-entity-bg text-danger-text',
  tx: 'bg-warning-fill dark:bg-entity-bg text-warning-text',
  default: 'bg-default-fill dark:bg-entity-bg text-default-text',
}

// Fill only — used for the animated absolute bg div in the chip-enhanced path.
const variantBgClass: Record<EntityVariant, string> = {
  name: 'bg-accent-fill',
  address: 'bg-success-fill',
  contract: 'bg-danger-fill',
  tx: 'bg-warning-fill',
  default: 'bg-default-fill',
}

// Text only — used for the pill in the chip-enhanced path (bg comes from the
// absolute div so the pill's own background must be transparent).
const variantTextClass: Record<EntityVariant, string> = {
  name: 'text-accent-text',
  address: 'text-success-text',
  contract: 'text-danger-text',
  tx: 'text-warning-text',
  default: 'text-default-text',
}

// Dashed rim on the fill of every copy of the hovered address (AddressHighlight).
const highlightClass: Record<EntityVariant, string> = {
  name: 'outline-1 outline-dashed outline-accent-text',
  address: 'outline-1 outline-dashed outline-success-text',
  contract: 'outline-1 outline-dashed outline-danger-text',
  tx: 'outline-1 outline-dashed outline-warning-text',
  default: 'outline-1 outline-dashed outline-default-text',
}

export const hoverBgClass: Record<EntityVariant, string> = {
  name: 'hover:bg-accent-fill dark:hover:bg-entity-bg',
  address: 'hover:bg-success-fill dark:hover:bg-entity-bg',
  contract: 'hover:bg-danger-fill dark:hover:bg-entity-bg',
  tx: 'hover:bg-warning-fill dark:hover:bg-entity-bg',
  default: 'hover:bg-default-fill dark:hover:bg-entity-bg',
}

// Shared pill layout. Typography comes from the Figma entity styles
// (text-entity-* utilities in src/styles/index.css): names are Semi-Mono 500,
// everything else Mono (WEB-595).
const pillBase =
  'inline-flex items-center h-5 px-1 rounded w-fit ' +
  'leading-none whitespace-nowrap no-underline'

// format-specific classes: truncate needs the min-width chain broken at every
// flex level so the fill shrinks WITH the text; wrap trades the fixed pill
// height for multi-line content that stays inside the fill.
const formatConstraintClass: Record<string, string> = {
  inline: '',
  truncate: 'max-w-full min-w-0',
  wrap: 'max-w-full min-w-0',
}
const formatPillClass: Record<string, string> = {
  inline: '',
  truncate: 'max-w-full min-w-0',
  wrap: 'h-auto min-h-5 max-w-full whitespace-normal',
}

/** Wrap + label: stack on mobile only; side-by-side from sm up. */
const labeledWrapPillClass =
  'max-sm:flex-col max-sm:items-start max-sm:gap-0.5 max-sm:w-fit'

const pillType = (variant: EntityVariant) =>
  variant === 'name' ? 'text-entity-name' : 'text-entity-base'

// Standalone pill: self-contained bg + text (used when there are no chips).
const pillClass = (variant: EntityVariant, className?: string) =>
  cn(pillBase, pillType(variant), variantClass[variant], className)

const chipClass = entityActionVariants()

interface EntityBadgeProps {
  readonly children?: ReactNode
  readonly variant: EntityVariant
  readonly className?: string
  /** Layout constraints for the outer badge, e.g. `max-w-72` in a table. */
  readonly containerClassName?: string
  /** Shorten encoded labelhashes in name text; links and copy keep the full value. */
  readonly shortenLabelhashes?: boolean
  /** Optional leading label rendered inside the pill */
  readonly label?: string
  /** ENS name — enables Name chip (→ /$name) + Copy chip */
  readonly name?: string
  /** Owner ENS name — enables Owner chip (→ /$ownerName) */
  readonly ownerName?: string
  /** Owner address — enables Owner chip (→ /addr/$ownerAddress) when ownerName is absent */
  readonly ownerAddress?: Address
  /** Address — enables Address chip (→ /addr/$address); on a name, the account it stands for */
  readonly address?: Address
  /** The HCA acting for this entity: adds chips to the HCA's address page and the HCA docs. */
  readonly hcaAddress?: Address
  /** Mark a contract `address` as a registry — enables Registry chip + primary action (→ /registry/$address) */
  readonly isRegistry?: boolean
  /** TLD label (e.g. "eth") — for a contract, enables a TLD chip + primary action (→ /tld/$tld) */
  readonly tld?: string
  /** Block explorer URL — enables Etherscan chip */
  readonly etherscanHref?: string
  /** Value to copy. Defaults: name → name, address/contract → address */
  readonly copyValue?: string
  /** Opt-in to a leading NameAvatar (only renders for variant="name" + name). */
  readonly showAvatar?: boolean
  /**
   * Figma entity type. "action" (default) always shows the fill; "content"
   * shows plain text at rest and only fills on hover/focus — meant for long
   * lists of hashes and values where permanent pills would be noisy.
   */
  readonly type?: 'action' | 'content'
  /**
   * Figma entity format. "inline" (default) sizes to its content; "truncate"
   * ellipsizes inside the fill when the container constrains it (tables);
   * "wrap" breaks long values across lines inside the fill. With a `label`,
   * wrap also stacks the label above the value on mobile only (`max-sm`),
   * keeping them side-by-side from `sm` up.
   */
  readonly format?: 'inline' | 'truncate' | 'wrap'
  /**
   * Drop the vertical padding the chip-enhanced variant reserves for its hover
   * chips, so the badge doesn't inflate dense rows. The chips still overflow on
   * hover (they're absolutely positioned) — only the reserved layout height is gone.
   */
  readonly compact?: boolean
}

const getEntityDisplay = ({
  children,
  variant,
  name,
  format,
  shortenLabelhashes,
}: Pick<
  EntityBadgeProps,
  'children' | 'variant' | 'name' | 'format' | 'shortenLabelhashes'
>) => {
  const displayValue = children ?? (variant === 'name' ? name : undefined)
  const displayText =
    variant === 'name' && shortenLabelhashes && typeof displayValue === 'string'
      ? displayValue.replace(
          /\[([a-fA-F0-9]{64})\]/g,
          (_, hash: string) => `[${hash.slice(0, 4)}…${hash.slice(-4)}]`,
        )
      : displayValue
  const fullText =
    typeof displayValue === 'string' &&
    (format === 'truncate' || displayText !== displayValue)
      ? displayValue
      : undefined
  return { text: displayText, title: fullText }
}

// Side-by-side uses margin; wrap stacks on mobile and uses gap there.
const labelSpacingClass = (stacksLabel: boolean) =>
  stacksLabel ? 'max-sm:mr-0 sm:mr-1' : 'mr-1'

const getContractName = (variant: EntityVariant, address?: Address) =>
  variant === 'contract' && address ? getEnsContractName(address) : undefined

const resolveCopyValue = (
  copyValue: string | undefined,
  variant: EntityVariant,
  name: string | undefined,
  address: Address | undefined,
) => copyValue ?? (variant === 'name' ? name : address) ?? ''

const primaryPaddingClass = (compact: boolean, hasAvatar: boolean) => {
  if (compact) return 'py-0'
  return hasAvatar ? 'py-2' : 'py-2.5'
}

// Touch stands in for hover: a tap on the pill opens the chips, a tap on a chip or elsewhere closes them.
const useEntityChipsTap = () => {
  const [isOpen, setIsOpen] = useState(false)
  const badgeRef = useRef<HTMLDivElement>(null)
  const chipsRef = useRef<HTMLDivElement>(null)
  const pointerTypeRef = useRef<string | undefined>(undefined)

  useEffect(() => {
    if (!isOpen) return
    const closeOnTapElsewhere = ({ target }: PointerEvent) => {
      if (target instanceof Node && badgeRef.current?.contains(target)) return
      setIsOpen(false)
    }
    document.addEventListener('pointerdown', closeOnTapElsewhere)
    return () =>
      document.removeEventListener('pointerdown', closeOnTapElsewhere)
  }, [isOpen])

  return {
    chipsRef,
    badgeProps: {
      ref: badgeRef,
      'data-chips-open': isOpen || undefined,
      onPointerDown: ({ pointerType }: { readonly pointerType: string }) => {
        pointerTypeRef.current = pointerType
      },
      onClickCapture: (event: MouseEvent) => {
        const tap = resolveEntityChipsTap({
          // A touch can end without a click (long press, cancelled scroll), so keyboard clicks (detail 0) skip the ref.
          pointerType: event.detail === 0 ? undefined : pointerTypeRef.current,
          target:
            event.target instanceof Node &&
            chipsRef.current?.contains(event.target)
              ? 'chip'
              : 'pill',
          isOpen,
        })
        pointerTypeRef.current = undefined
        setIsOpen(tap.isOpen)
        if (!tap.shouldBlockClick) return
        event.preventDefault()
        event.stopPropagation()
      },
    },
  }
}

/**
 * Parent-scope classes that restore EntityBadge's hover-chip horizontal padding
 * (`-ml-2` + inner `px-2`) for leading / left-column slots. Right-aligned badges
 * omit this so their right edge can share a common gutter with the row.
 */
export const entityBadgeLeadingPadScope =
  '[&_[data-entity-badge]]:-ml-2 [&_[data-entity-badge]>a]:px-2 [&_[data-entity-badge]>div:not([data-entity-chips])]:px-2'

export const EntityBadge = ({
  children,
  variant,
  className,
  containerClassName,
  shortenLabelhashes = true,
  label,
  name,
  ownerName,
  ownerAddress,
  address,
  hcaAddress,
  isRegistry = false,
  tld,
  etherscanHref,
  copyValue,
  showAvatar = false,
  type = 'action',
  format = 'inline',
  compact = false,
}: EntityBadgeProps) => {
  const stacksLabel = !!label && format === 'wrap'

  const labelContent = label ? (
    <span
      className={cn(
        'bg-background text-center text-entity-label leading-none px-1 py-0.5 rounded-[2px]',
        labelSpacingClass(stacksLabel),
      )}
    >
      {label}
    </span>
  ) : null

  const { data: resolverInterfaces } = useQuery({
    ...getSupportsInterfacesQueryOptions({
      address: address ?? zeroAddress,
      interfaces: Object.values(RESOLVER_INTERFACE_IDS),
    }),
    enabled: variant === 'contract' && !!address,
  })
  const isResolver = resolverInterfaces?.some(Boolean) === true
  const contractName = getContractName(variant, address)

  const highlight = useAddressHighlight(address)
  const chipsTap = useEntityChipsTap()

  const derivedCopyValue = resolveCopyValue(copyValue, variant, name, address)

  const resolvedAvatar =
    showAvatar && variant === 'name' && name ? (
      <NameAvatar
        name={name}
        width="20px"
        height="20px"
        rounded="rounded-[2px]"
      />
    ) : null

  const hasChips = !!(
    name ||
    ownerName ||
    ownerAddress ||
    address ||
    hcaAddress ||
    tld ||
    etherscanHref ||
    derivedCopyValue
  )

  const { text: displayText, title: fullText } = getEntityDisplay({
    children,
    variant,
    name,
    format,
    shortenLabelhashes,
  })
  const content = match(format)
    .with('truncate', () => <span className="truncate">{displayText}</span>)
    .with('wrap', () => <span className="break-all">{displayText}</span>)
    .with('inline', () => displayText)
    .exhaustive()

  if (!hasChips) {
    return (
      <span
        className={cn(
          pillClass(variant, className),
          'h-6 rounded',
          formatPillClass[format],
          stacksLabel && labeledWrapPillClass,
          type === 'content' && 'bg-transparent dark:bg-transparent',
          containerClassName,
        )}
        title={fullText}
      >
        {labelContent}
        {content}
      </span>
    )
  }

  // Real <Link>/<a> elements preserve middle-click, ⌘+click, "Open in new
  // tab", status-bar URL preview, and right-click affordances — none of
  // which work with a button + navigate() pattern.
  const primaryWrapperClass = cn(
    'inline-flex items-center gap-2 rounded cursor-pointer text-left no-underline',
    formatConstraintClass[format],
    // Keep the hit area hugging the stacked pill — otherwise wrap+label
    // stretches to the grid cell and leaves empty fill on the right.
    stacksLabel && 'w-fit max-w-full',
    // `py-2.5` reserves room for the hover chips (which sit above the pill). `compact`
    // drops it for dense rows — the chips still overflow, they just aren't reserved for.
    // avatar pills are h-6 (24px), so tighten the hover bridge to keep the
    // whole badge at exactly 40px like text-only pills (20px + 2*10px)
    primaryPaddingClass(compact, resolvedAvatar !== null),
  )

  const renderPrimary = () => {
    if (variant === 'name' && name) {
      return (
        <Link to="/$name" params={{ name }} className={primaryWrapperClass}>
          {pillNode}
        </Link>
      )
    }
    if (variant === 'address' && address) {
      return (
        <Link
          to="/addr/$addr"
          params={{ addr: address }}
          className={primaryWrapperClass}
        >
          {pillNode}
        </Link>
      )
    }
    if (variant === 'contract' && isRegistry && address) {
      return (
        <Link
          to="/registry/$address"
          params={{ address }}
          className={primaryWrapperClass}
        >
          {pillNode}
        </Link>
      )
    }
    if (variant === 'contract' && isResolver && address) {
      return (
        <Link
          to="/resolver/$address"
          params={{ address }}
          className={primaryWrapperClass}
        >
          {pillNode}
        </Link>
      )
    }
    if (variant === 'contract' && tld) {
      return (
        <Link to="/tld/$tld" params={{ tld }} className={primaryWrapperClass}>
          {pillNode}
        </Link>
      )
    }
    if (variant === 'contract' && !isRegistry && !isResolver && etherscanHref) {
      return (
        <a
          href={etherscanHref}
          target="_blank"
          rel="noopener noreferrer"
          className={primaryWrapperClass}
        >
          {pillNode}
        </a>
      )
    }
    if (variant === 'tx' && etherscanHref) {
      return (
        <a
          href={etherscanHref}
          target="_blank"
          rel="noopener noreferrer"
          className={primaryWrapperClass}
        >
          {pillNode}
        </a>
      )
    }
    return <div className={primaryWrapperClass}>{pillNode}</div>
  }

  /*
   * Chip-enhanced pill.
   *
   * An absolutely-positioned bg div lives *inside* a `relative` wrapper span
   * so it never affects layout. At rest it sits 2px outside the pill on every
   * side (matching the Figma "always-on" small halo). On group hover it
   * expands to 12px outside — the same zone the chips occupy — giving the
   * appearance of the badge growing to accommodate them. CSS inset transition
   * makes it smooth without any layout shift.
   */
  const pillNode = (
    <ChipEnhancedPill
      format={format}
      stacksLabel={stacksLabel}
      type={type}
      highlight={highlight}
      label={label}
      resolvedAvatar={resolvedAvatar}
      variant={variant}
      className={className}
      labelContent={labelContent}
      content={content}
    />
  )

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Not a control: the hover and focus handlers only report to the address highlight; a touch on the pill toggles its chips, which the keyboard reaches by focus
    <div
      {...chipsTap.badgeProps}
      data-entity-badge
      data-compact={compact}
      data-address-highlighted={highlight.isHighlighted || undefined}
      onPointerEnter={highlight.onPointerEnter}
      onPointerLeave={highlight.onPointerLeave}
      onFocus={highlight.onFocus}
      onBlur={highlight.onBlur}
      title={fullText}
      className={cn(
        'relative group/entity inline-flex',
        formatConstraintClass[format],
        stacksLabel && 'w-fit',
        containerClassName,
      )}
    >
      {/*
        Chip container's bottom-left corner sits INSIDE the hover zone:
        - `bottom: calc(100% - 6px)` puts chip bottom 6px below wrapper top
          (= 4px above pill top, bridged by the inner wrapper's py-2.5)
        - `left-2` puts chip left 8px inside wrapper from left
          (matching Figma's chip-to-bg-edge gap of 8px)
      */}
      <div
        ref={chipsTap.chipsRef}
        data-entity-chips
        className={cn(
          'absolute bottom-[calc(100%-6px)] left-2 flex flex-row gap-1 z-50',
          // Reveal on mouse hover and on keyboard focus-within the badge;
          // opacity/pointer-events (not display:none) keeps chips in the tab
          // order and the accessibility tree.
          'opacity-0 pointer-events-none transition-opacity',
          'group-hover/entity:opacity-100 group-hover/entity:pointer-events-auto',
          'group-has-[:focus-visible]/entity:opacity-100 group-has-[:focus-visible]/entity:pointer-events-auto',
          'group-data-[chips-open]/entity:opacity-100 group-data-[chips-open]/entity:pointer-events-auto',
        )}
      >
        {hcaAddress && (
          <>
            <Link
              to="/addr/$addr"
              params={{ addr: hcaAddress }}
              className={chipClass}
            >
              <ChipWalletIcon className="size-3.25" />
              HCA{' '}
              <span className="font-mono">
                {truncateAddress(hcaAddress, 5, 3)}
              </span>
            </Link>
            <a
              href={CONTRACT_DOCS.hca}
              target="_blank"
              rel="noopener noreferrer"
              className={chipClass}
            >
              <CircleHelp className="size-3.25" />
              About HCA
            </a>
          </>
        )}

        {variant === 'name' && name && (
          <Link to="/$name" params={{ name }} className={chipClass}>
            <ChipNameIcon className="size-3.25" />
            Name
          </Link>
        )}

        {variant === 'name' && ownerName && (
          <Link to="/$name" params={{ name: ownerName }} className={chipClass}>
            <ChipWalletIcon className="size-3.25" />
            Owner
          </Link>
        )}

        {variant === 'name' && !ownerName && ownerAddress && (
          <Link
            to="/addr/$addr"
            params={{ addr: ownerAddress }}
            className={chipClass}
          >
            <ChipWalletIcon className="size-3.25" />
            Owner
          </Link>
        )}

        {/* Pill is the primary name; the chip reaches the wallet. */}
        {variant === 'name' && address && (
          <Link
            to="/addr/$addr"
            params={{ addr: address }}
            className={chipClass}
          >
            <ChipWalletIcon className="size-3.25" />
            Address
          </Link>
        )}

        {variant === 'address' && address && (
          <Link
            to="/addr/$addr"
            params={{ addr: address }}
            className={chipClass}
          >
            <ChipWalletIcon className="size-3.25" />
            Address
          </Link>
        )}

        {variant === 'contract' && isResolver && address && (
          <Link
            to="/resolver/$address"
            params={{ address }}
            className={chipClass}
          >
            <ResolverIcon className="size-3.25" />
            Resolver
          </Link>
        )}

        {/* Auto-derived contract-name chip — suppressed when the caller gives an
            explicit `label` (e.g. "root registry"), which already names the pill. */}
        {!label && contractName && (
          <EntityActionCopy
            value={contractName}
            label={contractName}
            showIcon={false}
          />
        )}

        {variant === 'contract' && isRegistry && address && (
          <Link
            to="/registry/$address"
            params={{ address }}
            className={chipClass}
          >
            <HubIcon className="size-3.25" />
            Registry
          </Link>
        )}

        {variant === 'contract' && tld && (
          <Link to="/tld/$tld" params={{ tld }} className={chipClass}>
            <ChipNameIcon className="size-3.25" />
            TLD
          </Link>
        )}

        {derivedCopyValue && <EntityActionCopy value={derivedCopyValue} />}

        {variant !== 'default' && etherscanHref && (
          <a
            href={etherscanHref}
            target="_blank"
            rel="noopener noreferrer"
            className={chipClass}
          >
            <ChipLinkIcon className="size-3.25" />
            Etherscan
          </a>
        )}
      </div>

      {renderPrimary()}
    </div>
  )
}

interface ChipEnhancedPillProps
  extends Pick<EntityBadgeProps, 'variant' | 'className' | 'label'> {
  readonly format: NonNullable<EntityBadgeProps['format']>
  readonly stacksLabel: boolean
  readonly type: NonNullable<EntityBadgeProps['type']>
  readonly highlight: { readonly isHighlighted: boolean }
  readonly resolvedAvatar: ReactElement | null
  readonly labelContent: ReactNode
  readonly content: ReactNode
}

const ChipEnhancedPill = ({
  format,
  stacksLabel,
  type,
  highlight,
  label,
  resolvedAvatar,
  variant,
  className,
  labelContent,
  content,
}: ChipEnhancedPillProps) => {
  return (
    <span
      className={cn(
        'relative inline-flex items-center',
        formatConstraintClass[format],
        stacksLabel && 'w-fit max-w-full',
      )}
    >
      <span
        className={cn(
          'absolute rounded transition-[inset,opacity] duration-150',
          // Content entities keep the fill hidden until hover/focus reveals
          // the chips, so resting rows read as plain text.
          type === 'content' &&
            !highlight.isHighlighted &&
            'opacity-0 group-hover/entity:opacity-100 group-has-[:focus-visible]/entity:opacity-100 group-data-[chips-open]/entity:opacity-100',
          // Horizontal px-1 on the pill adds 4px of internal colored area on
          // each side; vertical centering in h-5 adds only 3px. Use -1px x-inset
          // vs -2px y-inset so the visible rim is equal (~5px) on all sides.
          // When a label is present its bg-background sub-chip acts as a visual
          // reference that makes the left strip read one pixel too wide, so
          // flush the x-inset to 0 in that case.
          'inset-y-[-2px]',
          // No label: bg extends 1px beyond pill edge → ~5px colored strip to text (matches top)
          // With label: label sub-chip (~18px) in a 20px pill leaves only 1px above it, so
          //   push x inset 1px *inside* the pill edge → 3px strip to sub-chip (matches top)
          label
            ? 'inset-x-px'
            : resolvedAvatar
              ? 'inset-x-[-2px]'
              : 'inset-x-[-1px]',
          'group-hover/entity:inset-[-12px] group-data-[chips-open]/entity:inset-[-12px]',
          variantBgClass[variant],
          highlight.isHighlighted && highlightClass[variant],
        )}
        aria-hidden="true"
      />
      <span
        className={cn(
          pillBase,
          pillType(variant),
          formatPillClass[format],
          'relative z-10',
          variantTextClass[variant],
          // Keep px-1 around the avatar so the fill visibly wraps it
          // and add gap-1 so avatar doesn't touch the text
          resolvedAvatar && 'h-6 gap-1.5',
          stacksLabel && labeledWrapPillClass,
          className,
        )}
      >
        {labelContent}
        {resolvedAvatar && <span className="shrink-0">{resolvedAvatar}</span>}
        {content}
      </span>
    </span>
  )
}
