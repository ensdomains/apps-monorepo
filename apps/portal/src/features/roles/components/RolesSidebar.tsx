import type { GetNameRolesAccountsReturnType } from '@ensdomains/ensjs/public/v2'
import type { Role } from '@ensdomains/ensjs/utils/v2'
import { useQuery } from '@tanstack/react-query'
import type { Row } from '@tanstack/react-table'
import { Trash2 } from 'lucide-react'
import { type PropsWithChildren, useMemo, useState } from 'react'
import type { Address } from 'viem'
import { useWalletClient } from 'wagmi'
import { CopyButton } from '@/components/CopyButton'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { getEnsOwnerQueryOptions } from '@/features/profile/hooks/useEnsOwner'
import { getNameResourceIdQueryOptions } from '@/features/registry/hooks/useNameResourceId'
import { RemoveUserConfirmDialog } from '@/features/roles/components/RemoveUserConfirmDialog'
import { RoleHistoryTable } from '@/features/roles/components/RoleHistoryTable'
import { useEditedPermissions } from '@/features/roles/hooks/useEditedPermissions'
import { useGrantRoles } from '@/features/roles/hooks/useGrantRoles'
import { useRemoveUserPlan } from '@/features/roles/hooks/useRemoveUserPlan'
import { useRevokeRoles } from '@/features/roles/hooks/useRevokeRoles'
import type {
  PendingRemove,
  PendingSave,
} from '@/features/roles/utils/buildRoleTransactionDescriptors'
import { buildRoleTransactions } from '@/features/roles/utils/buildRoleTransactions'
import { TransactionModal } from '@/features/transaction-manager/components/TransactionModal'
import { useFlowAttempt } from '@/features/transaction-manager/hooks/useFlowAttempt'
import { useTransactionModal } from '@/features/transaction-manager/hooks/useTransactionModal'
import { useIsMobile } from '@/hooks/use-mobile'
import { resourceIdForName } from '@/lib/resource/resourceId'
import { canCallerSetManagerRole, permissions } from '@/lib/roles/permissions'
import {
  computeRoleChanges,
  hasPermissionsChanged,
  roleToPermissions,
} from '@/lib/roles/rolesToPermissions'
import { cn } from '@/lib/utils'
import { truncateAddress } from '@/utils/formatting/truncateAddress'

type RolesSidebarProps<TData extends { items: string[]; account: Address }> =
  PropsWithChildren<{
    readonly row: Row<TData> | null
    readonly open: boolean
    readonly setOpen: React.Dispatch<React.SetStateAction<boolean>>
    readonly name: string
    readonly canManageRoles: boolean
    /** The connected wallet's `_ADMIN` roles on the name, root roles included. */
    readonly callerAdminRoles: ReadonlySet<Role>
    readonly registryAddress: Address
    /** Every account holding roles on the name — needed to spot last-admin revokes. */
    readonly roleHolders: GetNameRolesAccountsReturnType
  }>

export const RolesSidebar = <
  TData extends { items: string[]; account: Address },
>({
  children,
  row,
  open,
  setOpen,
  name,
  canManageRoles,
  callerAdminRoles,
  registryAddress,
  roleHolders,
}: RolesSidebarProps<TData>) => {
  const isMobile = useIsMobile()
  const [confirmOpen, setConfirmOpen] = useState(false)

  const [pendingSave, setPendingSave] = useState<PendingSave | null>(null)
  const [pendingRemove, setPendingRemove] = useState<PendingRemove | null>(null)

  const { data: walletClient } = useWalletClient()
  const callerAddress = walletClient?.account?.address
  const { closeModal, clearTransaction } = useTransactionModal()
  // Names the attempt currently in the modal, so a second change in the same
  // session can't be served by the first one's finished actor.
  const attempt = useFlowAttempt()

  const { grantRoles } = useGrantRoles()
  const { revokeRoles } = useRevokeRoles()
  // Resolved once, then carried into every call this sidebar builds (WEB-1458).
  const idFromName = resourceIdForName(name).unwrapOr(null)
  const { data: readId, isLoading: isReadingId } = useQuery({
    ...getNameResourceIdQueryOptions({ name, registryAddress }),
    enabled: idFromName === null,
  })
  const resourceId = idFromName ?? readId ?? null
  const isResourceIdLoading = isReadingId

  const selectedAccount = row?.original.account
  const { data: ownerData } = useQuery(getEnsOwnerQueryOptions({ name }))
  const isOwnerRole = selectedAccount === ownerData?.owner

  const originalRoles = useMemo(
    () => (row?.original.items ?? []) as Role[],
    [row],
  )

  const removePlan = useRemoveUserPlan({
    registryAddress,
    account: selectedAccount,
    currentRoles: originalRoles,
    roleHolders,
    ownerAddress: ownerData?.owner,
    callerAdminRoles,
  })

  const { editedPermissions, setEditedPermissions } = useEditedPermissions(row)

  const hasChanges = hasPermissionsChanged(
    roleToPermissions(originalRoles),
    editedPermissions,
  )
  const { rolesToGrant, rolesToRevoke } = computeRoleChanges(
    originalRoles,
    editedPermissions,
  )

  const handleDone = () => {
    closeModal()
    clearTransaction()
    setPendingSave(null)
    setPendingRemove(null)
    attempt.end()
    setOpen(false)
  }

  const handleSaveChanges = () => {
    const signer = walletClient?.account?.address
    if (!selectedAccount || !hasChanges || !signer) return

    setOpen(false)
    setPendingSave({
      account: selectedAccount,
      rolesToGrant: rolesToGrant as Role[],
      rolesToRevoke: rolesToRevoke as Role[],
    })
    setPendingRemove(null)
    attempt.start(signer)
  }

  const handleRemoveUser = () => {
    if (
      !selectedAccount ||
      removePlan.rolesToRevoke.length === 0 ||
      !callerAddress
    )
      return

    setConfirmOpen(false)
    setOpen(false)
    setPendingRemove({
      account: selectedAccount,
      roles: removePlan.rolesToRevoke,
    })
    setPendingSave(null)
    attempt.start(callerAddress)
  }

  const handlePermissionChange = (
    roleKey: string,
    permissionType: 'admin' | 'manager',
    checked: boolean,
  ) => {
    setEditedPermissions((prev) => {
      const newMap = new Map(prev)
      const current = newMap.get(roleKey) || { admin: false, manager: false }
      newMap.set(roleKey, { ...current, [permissionType]: checked })
      return newMap
    })
  }

  // No id, no writes: there is no resource to scope a grant or revoke to, and
  // guessing one is what WEB-1458 was about.
  const canWriteRoles = Boolean(resourceId) && !isResourceIdLoading
  const isWalletConnected = Boolean(walletClient?.account) && canWriteRoles
  const is2LD = name.split('.').length === 2

  const transactions =
    selectedAccount && resourceId
      ? buildRoleTransactions(
          pendingSave,
          pendingRemove,
          name,
          {
            grantRoles: (params) =>
              grantRoles({
                ...params,
                roles: [...params.roles],
              }),
            revokeRoles: (params) =>
              revokeRoles({
                ...params,
                roles: [...params.roles],
              }),
            handleDone,
          },
          registryAddress,
          attempt.scope,
          resourceId,
        )
      : []

  return (
    <>
      <Sheet open={open} onOpenChange={setOpen} defaultOpen={false}>
        {children}
        <SheetContent
          side={isMobile ? 'bottom' : 'right'}
          className="bg-background p-0"
        >
          <div className="h-full overflow-y-auto">
            <div className="flex h-full flex-col gap-6 p-6">
              <SheetHeader className="flex flex-row items-center justify-between gap-4 p-0">
                {selectedAccount ? (
                  <SheetTitle className="flex items-center gap-1 font-sans text-h2">
                    {truncateAddress(selectedAccount, 6, 4)}
                    <CopyButton value={selectedAccount} />
                  </SheetTitle>
                ) : null}
                {canManageRoles && selectedAccount && (
                  <Button
                    variant="outline"
                    disabled={
                      !isWalletConnected ||
                      removePlan.rolesToRevoke.length === 0
                    }
                    onClick={() => setConfirmOpen(true)}
                  >
                    <Trash2 className="size-4" />
                    Remove user
                  </Button>
                )}
              </SheetHeader>

              {row ? (
                <div className="flex flex-col gap-6">
                  {/* Permissions Section */}
                  <div className="overflow-hidden rounded-sm border border-border">
                    {permissions.map((permission, index) => {
                      const roleKey = permission.key
                      const canSetRole = canCallerSetManagerRole(
                        permission.key,
                        callerAdminRoles,
                        { is2LD },
                      )
                      const rolePerms = editedPermissions.get(roleKey) || {
                        admin: false,
                        manager: false,
                      }

                      return (
                        <div
                          key={permission.key}
                          className={cn(
                            'flex items-center justify-between gap-4 px-6 py-4',
                            index !== 0 && 'border-border border-t',
                            !canSetRole && 'text-muted-foreground',
                          )}
                        >
                          <div className="flex min-w-64 flex-1 flex-col gap-1">
                            <div className="font-medium">
                              {permission.title}
                            </div>
                            <div className="text-muted-foreground text-p">
                              {permission.description}
                            </div>
                          </div>
                          <div className="flex min-w-64 flex-1 items-center justify-end gap-4">
                            <div className="flex min-w-24 items-center gap-2">
                              <Checkbox
                                id={`${permission.key}-manager`}
                                checked={rolePerms.manager}
                                disabled={!canSetRole}
                                onCheckedChange={(checked) =>
                                  handlePermissionChange(
                                    roleKey,
                                    'manager',
                                    checked as boolean,
                                  )
                                }
                              />
                              <Label
                                htmlFor={`${permission.key}-manager`}
                                className={cn(
                                  'cursor-pointer font-medium',
                                  canSetRole
                                    ? 'text-foreground'
                                    : 'text-muted-foreground',
                                )}
                              >
                                User
                              </Label>
                            </div>
                            <div className="flex min-w-24 items-center gap-2">
                              <Checkbox
                                id={`${permission.key}-admin`}
                                checked={rolePerms.admin}
                                disabled
                              />
                              <Label
                                htmlFor={`${permission.key}-admin`}
                                className={cn(
                                  'cursor-pointer font-medium',
                                  canManageRoles
                                    ? 'text-foreground'
                                    : 'text-muted-foreground',
                                )}
                              >
                                Admin
                              </Label>
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>

                  {isOwnerRole && canManageRoles && (
                    <Alert variant="warning">
                      <AlertDescription>
                        This account is the owner of {name}. Removing or
                        changing its roles can lock you out of managing the
                        name.
                      </AlertDescription>
                    </Alert>
                  )}

                  <div className="flex justify-end">
                    <Button
                      variant="default"
                      disabled={!hasChanges || !isWalletConnected}
                      onClick={handleSaveChanges}
                    >
                      Save
                    </Button>
                  </div>

                  {/* History Section */}
                  <div className="mt-5 flex flex-col gap-4">
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <h3 className="font-medium text-h2 leading-snug">
                        History
                      </h3>
                    </div>

                    <div className="overflow-hidden rounded-sm border border-border p-0 [&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_th:first-child]:pl-4 [&_th:last-child]:pr-4">
                      <RoleHistoryTable
                        name={name}
                        registryAddress={registryAddress}
                        account={selectedAccount}
                      />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="py-12 text-center text-muted-foreground">
                  No role selected
                </div>
              )}
            </div>
          </div>

          <RemoveUserConfirmDialog
            isOpen={confirmOpen}
            onOpenChange={setConfirmOpen}
            onConfirm={handleRemoveUser}
            name={name}
            account={selectedAccount}
            plan={removePlan}
          />
        </SheetContent>
      </Sheet>

      {transactions.length > 0 && (
        <TransactionModal transactions={transactions} />
      )}
    </>
  )
}
