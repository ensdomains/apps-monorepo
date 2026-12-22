import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { getAddress } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import type {
  ResolverChoiceDraft,
  ResolverChoiceProblem,
} from '@/features/resolver/defaultResolver/resolverChoice'
import { truncateAddress } from '@/utils/formatting/truncateAddress'
import { ResolverChoiceField } from './ResolverChoiceField'

const DEFAULT = getAddress('0x00000000000000000000000000000000000000aa')
const OTHER = getAddress('0x00000000000000000000000000000000000000bb')

const Field = ({
  onDraft,
  problem = null,
}: {
  readonly onDraft: (draft: ResolverChoiceDraft) => void
  readonly problem?: ResolverChoiceProblem | null
}) => {
  const [draft, setDraft] = useState<ResolverChoiceDraft>({ kind: 'default' })
  return (
    <ResolverChoiceField
      label="Resolver for leon.eth"
      draft={draft}
      onDraftChange={(next) => {
        setDraft(next)
        onDraft(next)
      }}
      defaultResolver={{ address: DEFAULT, source: 'saved' }}
      otherResolvers={[OTHER]}
      otherResolversStatus="success"
      allowCreate
      problem={problem}
    />
  )
}

describe('ResolverChoiceField', () => {
  it('starts on the default and offers the wallet resolvers, a new one and a pasted address', () => {
    render(<Field onDraft={vi.fn()} />)

    const select = screen.getByRole('combobox', {
      name: 'Resolver for leon.eth',
    })
    expect(select).toHaveDisplayValue(
      `Your default resolver (${truncateAddress(DEFAULT)})`,
    )
    expect(
      screen.getAllByRole('option').map((option) => option.textContent),
    ).toEqual([
      `Your default resolver (${truncateAddress(DEFAULT)})`,
      `Your resolver ${truncateAddress(OTHER)}`,
      'Create a new resolver',
      'Another resolver address',
    ])
  })

  it.each([
    [
      `Your resolver ${truncateAddress(OTHER)}`,
      { kind: 'existing', address: OTHER },
    ],
    ['Create a new resolver', { kind: 'create' }],
  ] as const)('picks %s', async (label, draft) => {
    const onDraft = vi.fn()
    render(<Field onDraft={onDraft} />)

    await userEvent.selectOptions(screen.getByRole('combobox'), label)

    expect(onDraft).toHaveBeenLastCalledWith(draft)
  })

  it('asks for the address when pasting, and says why it cannot be used', async () => {
    const onDraft = vi.fn()
    render(<Field onDraft={onDraft} problem="not-writable" />)

    await userEvent.selectOptions(
      screen.getByRole('combobox'),
      'Another resolver address',
    )
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Resolver address' }),
      '0x1',
    )

    expect(onDraft).toHaveBeenLastCalledWith({ kind: 'paste', input: '0x1' })
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Your wallet can't edit records on this resolver",
    )
  })

  // A native select: the browser handles arrow keys; the test DOM only moves focus.
  it('is reached with Tab, then the pasted address field after it', async () => {
    const user = userEvent.setup()
    render(<Field onDraft={vi.fn()} />)

    await user.tab()
    expect(screen.getByRole('combobox')).toHaveFocus()
    await userEvent.selectOptions(
      screen.getByRole('combobox'),
      'Another resolver address',
    )
    await user.tab()
    expect(
      screen.getByRole('textbox', { name: 'Resolver address' }),
    ).toHaveFocus()
  })
})
