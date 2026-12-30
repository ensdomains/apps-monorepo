import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noForeignTestid } from '../../rules/noForeignTestid.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      projectService: true,
      tsconfigRootDir: join(import.meta.dirname, '../rule-fixtures'),
    },
  },
})

const screen = `declare const screen: {
  getByTestId: (id: string) => unknown
  getAllByTestId: (id: string) => unknown
  findByTestId: (id: string) => Promise<unknown>
  queryByTestId: (id: string) => unknown
  getByRole: (role: string, options?: { readonly name: string }) => unknown
  getByText: (text: string) => unknown
}
declare const vi: {
  mock: (path: string, factory: () => unknown) => void
  doMock: (path: string, factory: () => unknown) => void
}
declare const jest: { mock: (path: string, factory: () => unknown) => void }`

ruleTester.run('no-foreign-testid: stubs the test renders', noForeignTestid, {
  valid: [
    // A stub that renders text or a role is queried the way a user finds it.
    {
      code: `${screen}
vi.mock('./Chart', () => ({ Chart: () => <p>price chart</p> }))
export const shown = screen.getByText('price chart')`,
      filename: 'react.tsx',
    },
    // The file's own module mock renders a stub with that very id in place
    // of a component, and the test reads what the stub was given.
    {
      code: `${screen}
vi.mock('./Chart', () => ({ Chart: () => <div data-testid="chart" /> }))
export const shown = screen.getByTestId('chart')`,
      filename: 'react.tsx',
    },
    {
      code: `${screen}
vi.mock('./NameRow', () => ({
  NameRow: (props: { readonly label: string; readonly subnameCount: number }) => (
    <div data-subname-count={String(props.subnameCount)} data-testid="name-row">
      {props.label}
    </div>
  ),
}))
export const counts = (screen.getAllByTestId('name-row') as ReadonlyArray<HTMLElement>).map(
  (row) => [row.textContent, row.dataset.subnameCount],
)
export const none = screen.queryByTestId('name-row')`,
      filename: 'react.tsx',
    },
    {
      code: `${screen}
vi.doMock('./Chart', () => ({ Chart: () => <div data-testid={\`chart\`} /> }))
jest.mock('./Legend', () => ({ Legend: function Legend() { return <span data-testid={'legend'} /> } }))
export const chart = screen.findByTestId(\`chart\`)
export const legend = screen.getByTestId('legend')`,
      filename: 'react.tsx',
    },
    // An own stub whose element no role reaches, or whose element the rule
    // cannot see: a spread, a component, an attribute it cannot read.
    {
      code: `${screen}
vi.mock('./Row', () => ({ Row: (props: Record<string, unknown>) => <div {...props} data-testid="row" /> }))
vi.mock('./Field', () => ({ Field: (props: Record<string, unknown>) => <input {...props} data-testid="field" /> }))
vi.mock('./Logo', () => ({ Logo: () => <img alt="" data-testid="logo" /> }))
vi.mock('./Plain', () => ({ Plain: () => <a data-testid="plain-anchor">home</a> }))
vi.mock('./Secret', () => ({ Secret: () => <input type="password" data-testid="secret" /> }))
vi.mock('./Shown', () => ({ Shown: (props: { readonly role: string }) => <span role={props.role} data-testid="shown" /> }))
export const queried = [
  screen.getByTestId('row'),
  screen.getByTestId('field'),
  screen.getByTestId('logo'),
  screen.getByTestId('plain-anchor'),
  screen.getByTestId('secret'),
  screen.getByTestId('shown'),
]`,
      filename: 'react.tsx',
    },
    {
      code: `${screen}
const Stub = () => <button type="button">Save</button>
export const save = screen.getByRole('button', { name: 'Save' })
export { Stub }`,
      filename: 'react.tsx',
    },
  ],
  invalid: [
    {
      // An own stub whose element a role reaches is queried by its role.
      code: `${screen}
vi.mock('./Save', () => ({ Save: () => <button type="button" data-testid="save">Save</button> }))
vi.mock('./Back', () => ({ Back: (props: { readonly to: string }) => <a href={props.to} data-testid="back" /> }))
vi.mock('./Row', () => ({ Row: () => <div role="row" data-testid="row" /> }))
vi.mock('./Title', () => ({ Title: (props: Record<string, unknown>) => <h2 {...props} data-testid="title" /> }))
export const queried = [
  screen.getByTestId('save'),
  screen.getByTestId('back'),
  screen.getAllByTestId('row'),
  screen.getByTestId('title'),
]`,
      filename: 'react.tsx',
      errors: [
        { messageId: 'stubRole' },
        { messageId: 'stubRole' },
        { messageId: 'stubRole' },
        { messageId: 'stubRole' },
      ],
    },
    {
      // The component under test sets the id in its own file.
      code: `${screen}
export const shown = screen.getByTestId('chart')`,
      filename: 'react.tsx',
      errors: [{ messageId: 'testid' }],
    },
    {
      // The file's own stub sets another id than the one queried.
      code: `${screen}
vi.mock('./Chart', () => ({ Chart: () => <div data-testid="chart" /> }))
export const shown = screen.getByTestId('chart-legend')`,
      filename: 'react.tsx',
      errors: [{ messageId: 'testid' }],
    },
    {
      // A stub imported from a shared helper: this file sets no id.
      code: `${screen}
import { ChartStub } from './test-helpers'
vi.mock('./Chart', () => ({ Chart: ChartStub }))
export const shown = screen.getByTestId('chart')`,
      filename: 'react.tsx',
      errors: [{ messageId: 'testid' }],
    },
    {
      // Only the static start of a template id is known.
      code: `${screen}
vi.mock('./Row', () => ({ Row: (props: { readonly index: number }) => <div data-testid={\`row-\${props.index}\`} /> }))
export const first = screen.getByTestId('row-')`,
      filename: 'react.tsx',
      errors: [{ messageId: 'testid' }],
    },
    {
      // The id is set outside a module mock's factory.
      code: `${screen}
declare const spy: (path: string, factory: () => unknown) => void
spy('./Chart', () => ({ Chart: () => <div data-testid="chart" /> }))
export const shown = screen.getByTestId('chart')`,
      filename: 'react.tsx',
      errors: [{ messageId: 'testid' }],
    },
    {
      // Every query form, for an id the file renders itself.
      code: `${screen}
const Rows = () => <ul><li data-testid="row" /><li data-testid="row" /></ul>
export const rows = screen.getAllByTestId('row')
export const later = screen.findByTestId('row')
export const missing = screen.queryByTestId('row')
export { Rows }`,
      filename: 'react.tsx',
      errors: [
        { messageId: 'testid' },
        { messageId: 'testid' },
        { messageId: 'testid' },
      ],
    },
    {
      // A template id whose start the stub renders.
      code: `${screen}
const Row = (props: { readonly index: number }) => <div data-testid={\`row-\${props.index}\`} />
export const first = screen.getByTestId(\`row-\${1}\`)
export { Row }`,
      filename: 'react.tsx',
      errors: [{ messageId: 'testid' }],
    },
  ],
})
