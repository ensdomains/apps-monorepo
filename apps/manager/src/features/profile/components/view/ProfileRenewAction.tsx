import { Trans } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { ActionLink } from '@/components/ui/action-link'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { profileDisplayQueryOptions } from '@/features/profile/service/profileDisplayQueryOptions'
import {
  profileExpiryDateFromSeconds,
  profileExpiryQuery,
} from '@/features/profile/service/profileExpiry'
import { ThirdPartyRenewalDialog } from '@/features/renew/components/ThirdPartyRenewalDialog'
import { getV1RenewableQueryOptions } from '@/features/renew/data/queries/v1Renewable.query'
import { canRenewV2Name } from '@/features/renew/utils/renewableName'
import {
  getRenewalRoute,
  type RenewalProtocol,
} from '@/features/renew/utils/renewalProtocol'
import { shouldShowThirdPartyRenewalWarning } from '@/features/renew/utils/thirdPartyRenewalWarning'
import {
  actionLabelClassName,
  actionTooltipClassName,
  iconActionInnerClassName,
} from './ProfileAction.styles'

type ProfileRenewActionProps = {
  readonly className: string
  readonly isOwner?: boolean
  readonly name: string
  readonly protocol?: RenewalProtocol
}

export const ProfileRenewAction = ({
  className,
  isOwner,
  name,
  protocol,
}: ProfileRenewActionProps) => {
  const { data: expiryData } = useQuery({
    ...profileExpiryQuery(name, protocol),
    ...profileDisplayQueryOptions,
  })
  const expiryDate = profileExpiryDateFromSeconds(expiryData?.expiry)
  const resolvedProtocol = protocol ?? expiryData?.protocol ?? 'v2'
  const { data: isV1Renewable } = useQuery({
    ...getV1RenewableQueryOptions(name),
    enabled: resolvedProtocol === 'v1',
  })
  const canRenew =
    resolvedProtocol === 'v1'
      ? isV1Renewable === true
      : canRenewV2Name(name, expiryDate)

  if (!canRenew) return null

  const buttonContent = (
    <span className={iconActionInnerClassName}>
      <span className={actionLabelClassName}>
        <Trans>Renew</Trans>
      </span>
    </span>
  )

  if (isOwner === undefined) {
    return (
      <button className={className} disabled type="button">
        {buttonContent}
      </button>
    )
  }

  const tooltip = (
    <TooltipContent className={actionTooltipClassName}>
      <Trans>
        Extend this name’s <br />
        registration
      </Trans>
    </TooltipContent>
  )

  if (shouldShowThirdPartyRenewalWarning(isOwner)) {
    return (
      <Tooltip>
        <ThirdPartyRenewalDialog
          name={name}
          protocol={resolvedProtocol}
          trigger={
            <TooltipTrigger asChild>
              <button className={className} type="button">
                {buttonContent}
              </button>
            </TooltipTrigger>
          }
        />
        {tooltip}
      </Tooltip>
    )
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* not LinkButton: its default variant fixes the width at 191px */}
        <ActionLink
          className={className}
          params={{ name }}
          to={getRenewalRoute(resolvedProtocol)}
        >
          {buttonContent}
        </ActionLink>
      </TooltipTrigger>
      {tooltip}
    </Tooltip>
  )
}
