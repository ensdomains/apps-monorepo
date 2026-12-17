import type { Role } from '@ensdomains/ensjs/utils/v2'
import { fireEvent, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { registryRootPermissions } from '@/lib/roles/permissions'
import { RegistryRolePermissionList } from './RegistryRolePermissionList'

const EVERY_ADMIN = new Set<Role>(
  registryRootPermissions.map(({ adminKey }) => adminKey),
)

describe('RegistryRolePermissionList', () => {
  it('offers Unregister and the admin-only Can Transfer, and no Upgrade', () => {
    const onToggle = vi.fn()
    const { container } = render(
      <RegistryRolePermissionList
        selectedRoles={
          new Set<Role>([
            'ROLE_UNREGISTER',
            'ROLE_UNREGISTER_ADMIN',
            'ROLE_CAN_TRANSFER_ADMIN',
          ])
        }
        callerAdminRoles={EVERY_ADMIN}
        onToggle={onToggle}
      />,
    )
    const box = (role: Role) => container.querySelector(`#${role}`)

    for (const role of [
      'ROLE_UNREGISTER',
      'ROLE_UNREGISTER_ADMIN',
      'ROLE_CAN_TRANSFER_ADMIN',
    ] as const)
      expect(box(role)?.getAttribute('aria-checked')).toBe('true')
    expect(container.querySelector('#ROLE_CAN_TRANSFER')).toBeNull()
    expect(box('ROLE_UPGRADE')).toBeNull()
    expect(box('ROLE_UPGRADE_ADMIN')).toBeNull()

    const canTransfer = box('ROLE_CAN_TRANSFER_ADMIN')
    if (canTransfer) fireEvent.click(canTransfer)
    expect(onToggle).toHaveBeenCalledWith('ROLE_CAN_TRANSFER_ADMIN', false)
  })
})
