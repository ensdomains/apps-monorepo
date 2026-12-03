import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { Plural, Trans, useLingui } from '@lingui/react/macro'
import { useRef } from 'react'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { useTraitsPopover } from '@/features/migration/components/success/useTraitsPopover'
import { cn } from '@/lib/utils'
import type { HeldRole, HeldRolesState, RegistryRoleName } from '../heldRoles'
import { pillVariants } from './DashboardPills'

const PILL_CLASS = pillVariants({ tone: 'owner' })

const ROLE_LABELS: Readonly<Record<RegistryRoleName, MessageDescriptor>> = {
  ROLE_REGISTRAR: msg`Registrar`,
  ROLE_REGISTER_RESERVED: msg`Register Reserved`,
  ROLE_SET_PARENT: msg`Set Parent`,
  ROLE_UNREGISTER: msg`Unregister`,
  ROLE_RENEW: msg`Renew`,
  ROLE_SET_SUBREGISTRY: msg`Set Subregistry`,
  ROLE_SET_RESOLVER: msg`Set Resolver`,
  ROLE_CAN_TRANSFER: msg`Can Transfer`,
  ROLE_WAS_RESERVED: msg`Was Reserved`,
  ROLE_SET_URI: msg`Set URI`,
  ROLE_UPGRADE: msg`Upgrade`,
  ROLE_CAN_NAME: msg`Can Name`,
}

const RoleGrants = ({ role }: { readonly role: HeldRole }) => {
  if (role.isAdmin && role.isUser) return <Trans>Admin, User</Trans>
  return role.isAdmin ? <Trans>Admin</Trans> : <Trans>User</Trans>
}

/** An ENSv2 name's roles: the count, with the roles on hover or tap once they are read. */
export const RolesPill = ({
  heldRoles,
}: {
  readonly heldRoles: HeldRolesState
}) => {
  const { t, i18n } = useLingui()
  const { isOpen, onOpenChange, ...pointerHandlers } = useTraitsPopover()
  const pointerType = useRef('')

  if (typeof heldRoles === 'string' || heldRoles.count === 0)
    return (
      <span className={PILL_CLASS}>
        <Trans>Roles</Trans>
      </span>
    )

  return (
    <Popover onOpenChange={onOpenChange} open={isOpen}>
      <PopoverTrigger asChild>
        <button
          className={cn(
            PILL_CLASS,
            'hover:border-ens-lapis-100 hover:bg-ens-lapis-100 hover:text-ens-lapis-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ens-lapis-500 data-[state=open]:border-ens-lapis-100 data-[state=open]:bg-ens-lapis-100 data-[state=open]:text-ens-lapis-500',
          )}
          onClick={(event) => {
            // A mouse already opened it on hover, so its click must not close it.
            if (isOpen && event.detail > 0 && pointerType.current === 'mouse')
              event.preventDefault()
          }}
          onPointerDown={(event) => {
            pointerType.current = event.pointerType
          }}
          type="button"
          {...pointerHandlers}
        >
          <Plural one="# Role" other="# Roles" value={heldRoles.count} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={t`Roles on this name`}
        className="w-auto min-w-56 p-3 font-sans text-sm"
        collisionPadding={16}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => event.preventDefault()}
        {...pointerHandlers}
      >
        <ul className="flex flex-col gap-1.5">
          {heldRoles.roles.map((role) => (
            <li className="flex justify-between gap-4" key={role.role}>
              <span>{i18n._(ROLE_LABELS[role.role])}</span>
              <span className="text-muted-foreground">
                <RoleGrants role={role} />
              </span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
