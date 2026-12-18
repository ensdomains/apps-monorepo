import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { MessageCard } from './message-card'

describe('MessageCard', () => {
  it.each<[string, boolean]>([
    ['with', true],
    ['without', false],
  ])('keeps an icon slot only for a card %s an icon', (_, hasIcon) => {
    const { container } = render(
      <MessageCard
        icon={hasIcon ? <svg /> : undefined}
        title="Title"
        description="Description"
      />,
    )

    expect(container.querySelector('[data-slot="icon"]') !== null).toBe(hasIcon)
  })
})
