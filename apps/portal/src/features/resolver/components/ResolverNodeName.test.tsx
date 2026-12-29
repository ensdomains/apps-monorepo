import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { labelhash, namehash } from 'viem'
import { expect, it } from 'vitest'
import { ResolverNodeName } from './ResolverNodeName'

it('shows the original spelling and copies a path to the same node', async () => {
  const user = userEvent.setup()
  const displayName = 'zZ.eth'
  const name = `[${labelhash('zZ').slice(2)}].eth`
  render(<ResolverNodeName node={{ name, displayName }} />)
  expect(screen.getByText(displayName)).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Copy value' }))
  const copied = await navigator.clipboard.readText()
  expect(copied).toBe(name)
  expect(namehash(copied)).toBe(namehash(displayName))
})
