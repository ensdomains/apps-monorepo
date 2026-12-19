import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { maxComponentProps } from '../../rules/maxComponentProps.ts'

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

/** Props `p1` to `p<count>`, one to a line, as type members. */
const members = (count: number, first = 1): string =>
  Array.from(
    { length: count },
    (_, index) => `  p${first + index}: string`,
  ).join('\n')

/** The same props, one to a line, as a destructuring pattern's properties. */
const destructured = (count: number): string =>
  Array.from({ length: count }, (_, index) => `  p${index + 1},`).join('\n')

/** The findings for props on these lines. */
const at = (...lines: ReadonlyArray<number>) =>
  lines.map((line) => ({ messageId: 'tooMany' as const, line }))

ruleTester.run('max-component-props', maxComponentProps, {
  valid: [
    // Ten props, inline.
    {
      code: `export const Card = (props: {\n${members(10)}\n}) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
    },
    // Ten props of its own; those of a DOM element's props from another file do not count.
    {
      code: `import type { ComponentProps } from 'react'\ninterface CardProps extends ComponentProps<'div'> {\n${members(10)}\n}\nexport const Card = (props: CardProps) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
    },
    // A rest element is no prop.
    {
      code: `export const Card = ({\n${destructured(10)}\n  ...rest\n}) => <div {...rest}>{p1}</div>`,
      filename: 'react.tsx',
    },
    // An Omit of a type of another file counts nothing, and one whose keys are not string literals too.
    {
      code: `import type { State } from './state'\nexport const Card = (props: Omit<State, 'p1'>) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
    },
    {
      code: `type Local = {\n${members(14)}\n}\ntype Hidden = { p1: string }\nexport const Card = (props: Omit<Local, keyof Hidden>) => <div>{props.p2}</div>`,
      filename: 'react.tsx',
    },
    // A props type imported whole is not counted, nor what the parameter destructures from it.
    {
      code: `import type { CardProps } from './card'\nexport const Card = ({\n${destructured(12)}\n}: CardProps) => <div>{p1}</div>`,
      filename: 'react.tsx',
    },
    // Not a component: a lower-case name, or no JSX returned.
    {
      code: `export const card = (props: {\n${members(12)}\n}) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
    },
    {
      code: `export const Label = (props: {\n${members(12)}\n}) => props.p1`,
      filename: 'react.tsx',
    },
    // JSX only in a callback the function does not return.
    {
      code: `export function List(props: {\n${members(12)}\n}) { const render = () => <li /> ; return [props.p1, render] }`,
      filename: 'react.tsx',
    },
    // A prop declared again counts once: in an extending interface, in an
    // intersection that narrows it, and as a second signature of one method.
    {
      code: `interface BaseProps {\n${members(6)}\n}\ninterface CardProps extends BaseProps {\n  p6: string\n${members(4, 7)}\n}\nexport const Card = (props: CardProps) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
    },
    {
      code: `type BaseProps = {\n${members(9)}\n  p10?: string\n}\ntype CardProps = BaseProps & { p10: string }\nexport const Card = (props: CardProps) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
    },
    {
      code: `export const Card = (props: {\n${members(9)}\n  onPick(value: string): void\n  onPick(value: number): void\n}) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
    },
    // A computed key declared in a base interface and again in the extending one.
    {
      code: `const KEY = 'title'\ninterface BaseProps {\n${members(9)}\n  [KEY]: string\n}\ninterface CardProps extends BaseProps {\n  [KEY]: string\n}\nexport const Card = (props: CardProps) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
    },
    // A computed key is the prop TypeScript names it: a plain template, a
    // member of an `as const` object, and a constant are each `title`, ten in all.
    {
      code: `type BaseProps = {\n${members(9)}\n  [\`title\`]?: string\n}\ntype CardProps = BaseProps & { title: string }\nexport const Card = (props: CardProps) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
    },
    {
      code: `const Keys = { title: 'title' } as const\ntype BaseProps = {\n${members(9)}\n  [Keys.title]?: string\n}\ntype CardProps = BaseProps & { title: string }\nexport const Card = (props: CardProps) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
    },
    {
      code: `const KEY = 'title'\ntype BaseProps = {\n${members(9)}\n  [KEY]?: string\n}\ntype CardProps = BaseProps & { title: string }\nexport const Card = (props: CardProps) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
    },
    {
      code: `enum Field { Title = 'title' }\ntype BaseProps = {\n${members(9)}\n  [Field.Title]?: string\n}\ntype CardProps = BaseProps & { title: string }\nexport const Card = (props: CardProps) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
    },
    // Across parts, a computed key whose name this file does not hold is not
    // counted: it may declare again a prop another part names.
    {
      code: `import { KEY } from './keys'\ntype BaseProps = {\n${members(10)}\n}\ntype CardProps = BaseProps & { [KEY]: string }\nexport const Card = (props: CardProps) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
    },
  ],
  invalid: [
    // Eleven inline props: the eleventh, on line 12.
    {
      code: `export const Card = (props: {\n${members(11)}\n}) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
      errors: at(12),
    },
    // Twelve destructured props with no type: two findings.
    {
      code: `export const Card = ({\n${destructured(12)}\n}) => <div>{p1}</div>`,
      filename: 'react.tsx',
      errors: at(12, 13),
    },
    // A type alias of the file, followed by name, after the component.
    {
      code: `export function Card(props: CardProps) { return props.p1 ? <div /> : null }\ntype CardProps = {\n${members(12)}\n}`,
      filename: 'react.tsx',
      errors: at(13, 14),
    },
    // An interface of the file extending another of the file: six plus five.
    {
      code: `interface BaseProps {\n${members(6)}\n}\ninterface CardProps extends BaseProps {\n${members(5, 7)}\n}\nexport const Card = (props: CardProps) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
      errors: at(14),
    },
    // A prop declared again counts once, and the eleventh other prop is still reported.
    {
      code: `interface BaseProps {\n${members(6)}\n}\ninterface CardProps extends BaseProps {\n  p6: string\n${members(5, 7)}\n}\nexport const Card = (props: CardProps) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
      errors: at(15),
    },
    // A computed key is the prop its constant holds, not a prop of the constant's name.
    {
      code: `const label = 'aria-label'\nexport const Card = (props: {\n${members(9)}\n  [label]: string\n  label: string\n}) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
      errors: at(13),
    },
    // A member of an `as const` object that names another prop: eleven.
    {
      code: `const Keys = { title: 'heading' } as const\ntype BaseProps = {\n${members(9)}\n  [Keys.title]?: string\n}\ntype CardProps = BaseProps & { title: string }\nexport const Card = (props: CardProps) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
      errors: at(14),
    },
    // A template with no expression is the prop it spells: eleven.
    {
      code: `export const Card = (props: {\n${members(10)}\n  [\`p11\`]: string\n}) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
      errors: at(12),
    },
    // In one type literal, a computed key whose name this file does not hold
    // is a prop of its own: an imported name, a Symbol, a declared constant.
    {
      code: `import { KEY } from './keys'\nexport const Card = (props: {\n${members(10)}\n  [KEY]: string\n}) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
      errors: at(13),
    },
    {
      code: `const KEY = Symbol('title')\nexport const Card = (props: {\n${members(10)}\n  [KEY]: string\n}) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
      errors: at(13),
    },
    {
      code: `declare const KEY: 'heading'\nexport const Card = (props: {\n${members(10)}\n  [KEY]: string\n}) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
      errors: at(13),
    },
    // A constant taken from a pattern is not read by its initialiser: here
    // `Keys.title` is 'heading', not the outer 'title', so eleven.
    {
      code: `const { inner: Keys }: { readonly inner: { readonly title: 'heading' }; readonly title: 'title' } = { inner: { title: 'heading' }, title: 'title' }\nexport const Card = (props: {\n${members(9)}\n  title: string\n  [Keys.title]: string\n}) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
      errors: at(13),
    },
    // An intersection: the part of another file adds nothing, the inline part counts.
    {
      code: `import type { ComponentProps } from 'react'\nexport const Card = (props: ComponentProps<'div'> & Readonly<{\n${members(11)}\n}>) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
      errors: at(13),
    },
    // children counts like any other prop, and a method signature too.
    {
      code: `import type { ReactNode } from 'react'\nexport const Card = (props: {\n${members(9)}\n  children: ReactNode\n  onSave(): void\n}) => <div>{props.children}</div>`,
      filename: 'react.tsx',
      errors: at(13),
    },
    // Each key a Pick names, plus the inline part.
    {
      code: `import type { State } from './state'\ntype CardProps = Pick<\n  State,\n${Array.from({ length: 9 }, (_, index) => `  | 'key${index}'`).join('\n')}\n> & {\n${members(2)}\n}\nexport const Card = (props: CardProps) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
      errors: at(15),
    },
    // JSX returned through a callback: a list, or a match whose branches render.
    {
      code: `export function List(props: {\n${members(11)}\n}) { return [props.p1].map((item) => <li>{item}</li>) }`,
      filename: 'react.tsx',
      errors: at(12),
    },
    // An Omit of a type of this file: fourteen less two.
    {
      code: `type Local = {\n${members(14)}\n}\nexport const Card = (props: Omit<Local, 'p1' | 'p2'>) => <div>{props.p3}</div>`,
      filename: 'react.tsx',
      errors: at(14, 15),
    },
    // An interface extending an Omit of a type of this file: nine less one, plus three.
    {
      code: `type Base = {\n${members(9)}\n}\ninterface CardProps extends Omit<Base, 'p9'> {\n${members(3, 10)}\n}\nexport const Card = (props: CardProps) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
      errors: at(15),
    },
    // FC<Props> and React.FC<Props>, with a parameter of no type of its own.
    {
      code: `import type { FC } from 'react'\ntype CardProps = {\n${members(11)}\n}\nexport const Card: FC<CardProps> = (props) => <div>{props.p1}</div>`,
      filename: 'react.tsx',
      errors: at(13),
    },
    {
      code: `import type React from 'react'\ntype CardProps = {\n${members(11)}\n}\nexport const Card: React.FunctionComponent<CardProps> = ({ p1 }) => <div>{p1}</div>`,
      filename: 'react.tsx',
      errors: at(13),
    },
    // FC of a type of another file: what the parameter destructures.
    {
      code: `import type { FC } from 'react'\nimport type { CardProps } from './card'\nexport const Card: FC<CardProps> = ({\n${destructured(11)}\n}) => <div>{p1}</div>`,
      filename: 'react.tsx',
      errors: at(14),
    },
    // Inside memo(…), and inside forwardRef(…) with the props as its type argument.
    {
      code: `import { memo } from 'react'\nexport const Card = memo((props: {\n${members(11)}\n}) => <div>{props.p1}</div>)`,
      filename: 'react.tsx',
      errors: at(13),
    },
    {
      code: `import { forwardRef } from 'react'\ntype CardProps = {\n${members(11)}\n}\nexport const Card = forwardRef<HTMLDivElement, CardProps>((props, ref) => <div ref={ref}>{props.p1}</div>)`,
      filename: 'react.tsx',
      errors: at(13),
    },
    // Inside memo(…) on a namespace import of another name.
    {
      code: `import * as R from 'react'\nexport const Card = R.memo((props: {\n${members(11)}\n}) => <div>{props.p1}</div>)`,
      filename: 'react.tsx',
      errors: at(13),
    },
    // Inside React.memo(React.forwardRef(…)).
    {
      code: `import React from 'react'\nexport const Card = React.memo(React.forwardRef((props: {\n${members(11)}\n}) => <div>{props.p1}</div>))`,
      filename: 'react.tsx',
      errors: at(13),
    },
  ],
})
