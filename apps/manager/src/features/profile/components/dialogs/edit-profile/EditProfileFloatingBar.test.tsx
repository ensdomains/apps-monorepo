import { fireEvent, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { render } from '@/utils/test-utils'
import { EditProfileFloatingBar } from './EditProfileFloatingBar'

const Harness = () => {
  const [isOpen, setIsOpen] = useState(false)
  return (
    <EditProfileFloatingBar
      isOpen={isOpen}
      onEscape={() => setIsOpen(false)}
      rightActions={
        <button onClick={() => setIsOpen(true)} type="button">
          Edit Profile
        </button>
      }
    >
      <button onClick={() => setIsOpen(false)} type="button">
        Cancel
      </button>
    </EditProfileFloatingBar>
  )
}

const openEditor = async () => {
  render(<Harness />)
  const trigger = screen.getByRole('button', { name: 'Edit Profile' })
  trigger.focus()
  fireEvent.click(trigger)
  const cancel = await screen.findByRole('button', { name: 'Cancel' })
  await waitFor(() =>
    expect(cancel.closest('[tabindex="-1"]')).toBe(document.activeElement),
  )
  return { cancel, trigger }
}

describe('EditProfileFloatingBar focus', () => {
  it.each([
    [
      'Cancel',
      (cancel: HTMLElement) => {
        cancel.focus()
        fireEvent.click(cancel)
      },
    ],
    [
      'Escape',
      (cancel: HTMLElement) => {
        cancel.focus()
        fireEvent.keyDown(cancel, { key: 'Escape' })
      },
    ],
  ])('returns focus to the trigger after closing with %s', async (_, close) => {
    const { cancel, trigger } = await openEditor()

    close(cancel)

    await waitFor(() => expect(document.activeElement).toBe(trigger))
  })
})
