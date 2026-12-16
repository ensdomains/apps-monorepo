import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { TransactionWaitCountdown } from './TransactionWaitCountdown'

describe('TransactionWaitCountdown', () => {
  it('keeps its own classes apart from a class the caller passes', () => {
    render(
      <TransactionWaitCountdown
        className="ml-2"
        waitUntil={Date.now() + 5000}
      />,
    )
    const countdown = screen.getByText(/Ready in/)
    expect(countdown).toHaveClass('ml-2')
    expect(countdown).toHaveClass('text-small')
  })
})
