import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { findByInWaitFor } from '../../rules/findByInWaitFor.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      projectService: true,
      tsconfigRootDir: join(import.meta.dirname, '..', 'rule-fixtures'),
    },
  },
})

const testing = `
declare const waitFor: (callback: () => unknown) => Promise<void>
declare const expect: (value: unknown) => any
declare const spy: () => void
declare const screen: Record<string, (...args: ReadonlyArray<unknown>) => any>
declare const within: (element: unknown) => Record<string, (...args: ReadonlyArray<unknown>) => any>
declare const getByText: (text: string) => unknown
declare const findByName: (name: string) => Promise<unknown>
declare const rooms: { getByName: (name: string) => unknown }
`

const inTest = (body: string): string =>
  `${testing} export const run = async () => { ${body} }`

ruleTester.run('find-by-in-wait-for', findByInWaitFor, {
  valid: [
    // A helper whose name only looks like a query.
    inTest(
      "await waitFor(async () => { expect(await findByName('alice.eth')).toBeDefined() })",
    ),
    inTest("void waitFor(() => rooms.getByName('lobby'))"),
    inTest(
      "await waitFor(() => { expect(rooms.getByName('lobby')).toBeTruthy() })",
    ),
    inTest(
      "void waitFor(async () => { const name = await findByName('alice.eth'); expect(name).toBeDefined() })",
    ),
    // A bare findBy query.
    inTest("await screen.findByText('Saved')"),
    // An absence assertion is what waitFor is for.
    inTest(
      "await waitFor(() => { expect(screen.queryByText('Saving')).not.toBeInTheDocument() })",
    ),
    inTest(
      "await waitFor(() => { expect(screen.queryByText('Saving')).toBeNull() })",
    ),
    // An assertion on something other than presence.
    inTest(
      "await waitFor(() => { expect(screen.getByRole('button')).toBeEnabled() })",
    ),
    inTest(
      "await waitFor(() => { expect(screen.getByText('Saved')).toBeVisible() })",
    ),
    // More than one statement has no findBy form.
    inTest(
      "await waitFor(() => { expect(screen.getByText('Saved')).toBeInTheDocument(); expect(spy).toHaveBeenCalled() })",
    ),
    // No query inside.
    inTest('await waitFor(() => { expect(spy).toHaveBeenCalled() })'),
    // The awaited one-expression forms are prefer-find-by's own.
    inTest("await waitFor(() => screen.getByRole('dialog'))"),
    inTest(
      "await waitFor(() => expect(screen.getByText('Saved')).toBeInTheDocument())",
    ),
    inTest(
      "await waitFor(async () => { const button = await screen.findByRole('button'); expect(button).toBeEnabled() })",
    ),
    // A first argument that is no callback, as in XState's waitFor.
    `declare const waitFor: (actor: unknown, done: (state: unknown) => boolean) => Promise<void>
    declare const actor: { getByText: () => unknown }
    export const run = async () => { await waitFor(actor, () => true) }`,
  ],
  invalid: [
    {
      code: inTest(
        "await waitFor(() => { expect(screen.getByText('Saved')).toBeInTheDocument() })",
      ),
      errors: [{ messageId: 'findBy', data: { query: 'getByText' } }],
    },
    {
      code: inTest("await waitFor(() => { screen.getByRole('dialog') })"),
      errors: [{ messageId: 'findBy' }],
    },
    {
      code: inTest(
        "await waitFor(() => { return screen.getByRole('dialog') })",
      ),
      errors: [{ messageId: 'findBy' }],
    },
    {
      code: inTest(
        "await waitFor(() => { expect(within(screen.getByRole('row')).queryByText('Owner')).toBeTruthy() })",
      ),
      errors: [{ messageId: 'findBy', data: { query: 'queryByText' } }],
    },
    {
      code: inTest(
        "await waitFor(async () => { expect(await screen.findByText('Saved')).toBeDefined() })",
      ),
      errors: [{ messageId: 'findBy', data: { query: 'findByText' } }],
    },
    {
      code: inTest(
        "await waitFor(() => { expect(getByText('Saved')).not.toBeNull() })",
      ),
      errors: [{ messageId: 'findBy' }],
    },
    {
      code: inTest("void waitFor(() => screen.getByRole('dialog'))"),
      errors: [{ messageId: 'findBy', data: { query: 'getByRole' } }],
    },
    {
      code: inTest(
        "return waitFor(() => expect(getByText('Saved')).toBeInTheDocument())",
      ),
      errors: [{ messageId: 'findBy' }],
    },
    {
      code: inTest(
        "void waitFor(async () => { const button = await screen.findByRole('button'); expect(button).toBeEnabled() })",
      ),
      errors: [{ messageId: 'findBy', data: { query: 'findByRole' } }],
    },
  ],
})
