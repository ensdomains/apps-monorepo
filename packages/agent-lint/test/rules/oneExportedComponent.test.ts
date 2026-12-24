import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import {
  BASE_EXPORTS_SETTING,
  oneExportedComponent,
} from '../../rules/oneExportedComponent.ts'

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

/** The finding for the exported component `name` after the first, on this line. */
const another = (name: string, line: number) => ({
  messageId: 'another' as const,
  data: { name },
  line,
})

/** The settings agent-lint passes when the file's base version exported `names`; the tester names the file as given. */
const atBase = (...names: ReadonlyArray<string>) => ({
  [BASE_EXPORTS_SETTING]: { 'react.tsx': names },
})

ruleTester.run('one-exported-component', oneExportedComponent, {
  valid: [
    // The base exported both: moved, in another order.
    {
      code: 'export const Badge = () => <span />\nexport const Card = () => <div />',
      filename: 'react.tsx',
      settings: atBase('Card', 'Badge'),
    },
    // The base exported four parts by their own names and by aliases; the aliases of three are left.
    {
      code: 'const PartRoot = () => <div />\nconst PartImage = () => <img />\nconst PartFallback = () => <span />\nconst Root = PartRoot\nconst Image = PartImage\nconst Fallback = PartFallback\nexport { Fallback, Image, Root }',
      filename: 'react.tsx',
      settings: atBase('PartRoot', 'PartImage', 'PartFallback', 'PartLoading'),
    },
    // The first of three renamed: no more exported components than at the base.
    {
      code: 'export const Box = () => <div />\nexport const Badge = () => <span />\nexport const Chip = () => <b />',
      filename: 'react.tsx',
      settings: atBase('Card', 'Badge', 'Chip'),
    },
    // One exported component; the others are used inside it.
    {
      code: 'const Row = () => <li />\nconst List = () => <ul><Row /></ul>\nexport const Page = () => <List />',
      filename: 'react.tsx',
    },
    // Exported twice, counted once.
    {
      code: 'export const Card = () => <div />\nexport { Card as Box }\nexport default Card',
      filename: 'react.tsx',
    },
    // One component exported wrapped and bare, and under two names.
    {
      code: "import { memo } from 'react'\nfunction CardInner() { return <div /> }\nexport const Card = memo(CardInner)\nexport { CardInner }\nconst Box = CardInner\nexport { Box }",
      filename: 'react.tsx',
    },
    // A re-export from another file.
    {
      code: "export const Card = () => <div />\nexport { Box } from './box'\nexport * from './panel'",
      filename: 'react.tsx',
    },
    // A type, a hook, a constant, a plain function and a constant in capitals that holds JSX.
    {
      code: 'export type CardProps = { title: string }\nexport const useCard = () => <div />\nexport const SIZE = 2\nexport const label = () => <span />\nexport const ICON = <svg />\nexport const Card = () => <div />',
      filename: 'react.tsx',
    },
    // An object that holds components, and a part set on its primary as a property.
    {
      code: 'const Header = () => <header />\nconst Root = () => <div />\nexport const Card = { Root, Header }\nexport const Panel = () => <section />\nPanel.Header = Header',
      filename: 'react.tsx',
    },
    // A component of the same name inside a function is not this file's export.
    {
      code: 'const Row = 1\nexport const Table = () => { const Row = () => <tr />; return <Row /> }\nexport { Row }',
      filename: 'react.tsx',
    },
    // A capitalised function that returns no JSX.
    {
      code: 'export const Card = () => <div />\nexport const Format = (value: string) => value.trim()',
      filename: 'react.tsx',
    },
  ],
  invalid: [
    // A component added above the one the base exported: reported at the new one.
    {
      code: 'export const Badge = () => <span />\nexport const Card = () => <div />',
      filename: 'react.tsx',
      settings: atBase('Card'),
      errors: [another('Badge', 1)],
    },
    // Two added to a file whose base exported none: the first is kept.
    {
      code: 'export const Card = () => <div />\nexport const Badge = () => <span />',
      filename: 'react.tsx',
      settings: atBase(),
      errors: [another('Badge', 2)],
    },
    // One renamed and one added: only the rise, at the last that the base did not export.
    {
      code: 'export const Box = () => <div />\nexport const Badge = () => <span />\nexport const Chip = () => <b />',
      filename: 'react.tsx',
      settings: atBase('Card', 'Badge'),
      errors: [another('Chip', 3)],
    },
    // Two by declaration: the second is reported.
    {
      code: 'export const Card = () => <div />\nexport function Badge() { return <span /> }',
      filename: 'react.tsx',
      errors: [another('Badge', 2)],
    },
    // memo(…) and forwardRef(…), and a default export by declaration.
    {
      code: "import { forwardRef, memo } from 'react'\nexport const Card = memo(() => <div />)\nexport const Field = forwardRef<HTMLInputElement>((_props, ref) => <input ref={ref} />)\nexport default function Page() { return <main /> }",
      filename: 'react.tsx',
      errors: [another('Field', 3), another('Page', 4)],
    },
    // A component wrapped in both memo and forwardRef, bare and on React.
    {
      code: "import React, { forwardRef, memo } from 'react'\nexport const Card = memo(forwardRef(() => <div />))\nexport const Badge = React.memo(React.forwardRef(() => <span />))",
      filename: 'react.tsx',
      errors: [another('Badge', 3)],
    },
    // memo(…) on a namespace import of another name.
    {
      code: "import * as R from 'react'\nexport const Card = () => <div />\nexport const Badge = R.memo(() => <span />)",
      filename: 'react.tsx',
      errors: [another('Badge', 3)],
    },
    // A component exported by reference: memo(Name), forwardRef(Name), export default memo(Name), an alias.
    {
      code: "import { forwardRef, memo } from 'react'\nexport const Card = () => <div />\nfunction Inner() { return <span /> }\nexport const Second = memo(Inner)",
      filename: 'react.tsx',
      errors: [another('Second', 4)],
    },
    {
      code: "import { forwardRef } from 'react'\nexport const Card = () => <div />\nconst Inner = () => <span />\nexport const Second = forwardRef(Inner)",
      filename: 'react.tsx',
      errors: [another('Second', 4)],
    },
    {
      code: "import { memo } from 'react'\nexport const Card = () => <div />\nfunction Inner() { return <span /> }\nexport default memo(Inner)",
      filename: 'react.tsx',
      errors: [another('Inner', 3)],
    },
    {
      code: 'export const Card = () => <div />\nconst Inner = () => <span />\nconst Second = Inner\nexport { Second }',
      filename: 'react.tsx',
      errors: [another('Second', 3)],
    },
    // A later export of a component this file declares, reported at its name, in the file's order.
    {
      code: 'const Card = () => <div />\nconst Badge = () => <span />\nexport { Badge, Card }',
      filename: 'react.tsx',
      errors: [another('Badge', 2)],
    },
    // export default of a declared component.
    {
      code: 'export const Card = () => <div />\nconst Page = () => <main />\nexport default Page',
      filename: 'react.tsx',
      errors: [another('Page', 2)],
    },
    // Three exported: two findings.
    {
      code: 'export const Card = () => <div />\nexport const Badge = () => <span />\nexport const Chip = () => <b />',
      filename: 'react.tsx',
      errors: [another('Badge', 2), another('Chip', 3)],
    },
  ],
})
