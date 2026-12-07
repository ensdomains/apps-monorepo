import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { RegistrationDurationPicker } from './RegistrationDurationPicker'

const renderPicker = (value: number) => {
  const onChange = vi.fn()
  render(<RegistrationDurationPicker value={value} onChange={onChange} />)
  return onChange
}

it.each([
  ['Add a year', 3],
  ['Remove a year', 1],
])('“%s” moves two years to %i', async (buttonName, expected) => {
  const onChange = renderPicker(2)

  await userEvent.click(screen.getByRole('button', { name: buttonName }))

  expect(onChange).toHaveBeenCalledWith(expected)
})

it('can’t remove a year below the minimum', () => {
  renderPicker(1)

  expect(screen.getByRole('button', { name: 'Remove a year' })).toBeDisabled()
})
