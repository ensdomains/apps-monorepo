import { Plural, Trans } from '@lingui/react/macro'
import { cva } from 'class-variance-authority'
import { match, P } from 'ts-pattern'
import ensMarkBadge from '@/assets/ens-mark-badge.svg'
import type { NameRole } from '../nameRoles'
import type { SubnameCount } from '../subnameCounts'

export const pillVariants = cva(
  'inline-flex h-5 w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 font-sans text-sm leading-none tracking-[0.28px]',
  {
    variants: {
      tone: {
        eligibleUpgrade: 'bg-ens-garnet-100 text-ens-garnet-500',
        ensv1Only: 'border-[0.5px] border-ens-peridot-500 text-ens-peridot-500',
        owner: 'border-[0.5px] border-ens-peridot-900 text-ens-peridot-900',
        manager: 'border-[0.5px] border-ens-peridot-900 text-ens-peridot-900',
        // The same hairline as the role pills; Tailwind has no 0.5px border.
        subnames: 'border-[0.5px] border-ens-quartz-360 text-ens-quartz-550',
        subnamesUnavailable:
          'border-[0.5px] border-ens-quartz-360 border-dashed text-ens-quartz-380',
      },
    },
  },
)

const EnsMark = () => (
  <img alt="" className="size-4 shrink-0" src={ensMarkBadge} />
)

export const EligibleForUpgradePill = () => (
  <span className={pillVariants({ tone: 'eligibleUpgrade' })}>
    <EnsMark />
    <Trans>Eligible for upgrade</Trans>
  </span>
)

export const Ensv1Pill = ({ isOnly }: { readonly isOnly: boolean }) => (
  <span className={pillVariants({ tone: 'ensv1Only' })}>
    <EnsMark />
    {isOnly ? <Trans>ENSv1 only</Trans> : <Trans>ENSv1</Trans>}
  </span>
)

export type { NameRole }

export const RolePill = ({
  role,
}: {
  readonly role: Exclude<NameRole, 'roles'>
}) => (
  <span className={pillVariants({ tone: role })}>
    {role === 'owner' ? <Trans>Owner</Trans> : <Trans>Manager</Trans>}
  </span>
)

export const SubnameCountPill = ({
  count: state,
}: {
  readonly count: SubnameCount
}) =>
  match(state)
    .with('pending', () => (
      <span className="h-5 w-24 shrink-0 animate-pulse rounded-full bg-gray-200">
        <span className="sr-only">
          <Trans>Counting subnames</Trans>
        </span>
      </span>
    ))
    .with('unavailable', () => (
      <span className={pillVariants({ tone: 'subnamesUnavailable' })}>
        <Trans>Subname count unavailable</Trans>
      </span>
    ))
    .with(P.number, (count) => (
      <span className={pillVariants({ tone: 'subnames' })}>
        <Plural one="# subname" other="# subnames" value={count} />
      </span>
    ))
    .exhaustive()
