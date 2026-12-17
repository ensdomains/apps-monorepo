import type { Role } from '@ensdomains/ensjs/utils/v2'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  registryRootGrantPermissions,
  registryRootPermissions,
} from '@/lib/roles/permissions'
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
    expect(
      screen
        .getByText('Can Transfer')
        .closest('.justify-between')
        ?.querySelectorAll('[role="checkbox"]'),
    ).toHaveLength(1)
    expect(box('ROLE_UPGRADE')).toBeNull()
    expect(box('ROLE_UPGRADE_ADMIN')).toBeNull()

    const canTransfer = box('ROLE_CAN_TRANSFER_ADMIN')
    if (canTransfer) fireEvent.click(canTransfer)
    expect(onToggle).toHaveBeenCalledWith('ROLE_CAN_TRANSFER_ADMIN', false)
  })

  it('leaves Can Transfer out of Add user, as granting it only blocks emancipation', () => {
    const { container } = render(
      <RegistryRolePermissionList
        rows={registryRootGrantPermissions}
        selectedRoles={new Set<Role>()}
        callerAdminRoles={EVERY_ADMIN}
        onToggle={vi.fn()}
      />,
    )

    expect(container.querySelector('#ROLE_UNREGISTER_ADMIN')).not.toBeNull()
    expect(container.querySelector('#ROLE_CAN_TRANSFER_ADMIN')).toBeNull()
  })
})
