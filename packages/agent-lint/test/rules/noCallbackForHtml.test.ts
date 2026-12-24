import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noCallbackForHtml } from '../../rules/noCallbackForHtml.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const ruleTester = new RuleTester({
  languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
})

const IMPORT = "import { useCallback, useEffect } from 'react'\n"

/** A component file that imports the hooks and renders `body`. */
const component = (body: string) => ({
  code: `${IMPORT}export const Panel = () => {\n${body}\n}\n`,
  filename: 'panel.tsx',
})

const reported = (body: string, count = 1) => ({
  ...component(body),
  errors: Array.from({ length: count }, () => ({
    messageId: 'htmlOnly' as const,
  })),
})

const GO = 'const go = useCallback(() => {}, [])'

ruleTester.run('no-callback-for-html', noCallbackForHtml, {
  valid: [
    // Also in an effect's dependency list.
    component(
      `${GO}\nuseEffect(() => {}, [go])\nreturn <button onClick={go} type="button" />`,
    ),
    // Also in another useCallback's dependency list and body.
    component(
      `${GO}\nconst run = useCallback(() => go(), [go])\nreturn <div onScroll={go}><input onChange={() => run()} /></div>`,
    ),
    // A component's prop, with or without a plain element beside it.
    component(`${GO}\nreturn <Child onPick={go} />`),
    component(
      `${GO}\nreturn <div><button onClick={go} type="button" /><Child onPick={go} /></div>`,
    ),
    // A member tag is a component, such as an animation wrapper.
    component(`${GO}\nreturn <motion.div onTap={go} />`),
    // A custom element, whose props React may set as properties.
    component(`${GO}\nreturn <my-widget onpick={go} />`),
    // A ref callback runs again whenever its function changes.
    component(`${GO}\nreturn <div ref={go} />`),
    // Called inside another function.
    component(
      `${GO}\nconst run = () => go()\nreturn <button onClick={run} type="button" />`,
    ),
    // Wrapped in an arrow, or not the whole value of the attribute.
    component(`${GO}\nreturn <button onClick={() => go()} type="button" />`),
    component(
      `${GO}\nconst flag = Math.random() > 0.5\nreturn <button onClick={flag ? go : undefined} type="button" />`,
    ),
    // Handed to an element through a spread.
    component(`${GO}\nreturn <button {...{ onClick: go }} type="button" />`),
    // Given to a custom hook, stored in a ref, put in an object, returned.
    component(
      `${GO}\nuseShortcut(go)\nreturn <button onClick={go} type="button" />`,
    ),
    component(
      `${GO}\nconst latest = { current: go }\nreturn <button onClick={latest.current} type="button" />`,
    ),
    component(`${GO}\nreturn { go }`),
    component(`${GO}\nreturn go`),
    // No reference at all.
    component(`${GO}\nreturn <div />`),
    // A destructured binding, and a let.
    component(
      'const [go] = [useCallback(() => {}, [])]\nreturn <button onClick={go} type="button" />',
    ),
    component(
      `let go = useCallback(() => {}, [])\nreturn <button onClick={go} type="button" />`,
    ),
    // A function of that name that does not come from react.
    {
      code: 'const useCallback = (callback: () => void) => callback\nexport const Panel = () => {\nconst go = useCallback(() => {})\nreturn <button onClick={go} type="button" />\n}\n',
      filename: 'panel.tsx',
    },
    {
      code: 'import * as React from \'preact/compat\'\nexport const Panel = () => {\nconst go = React.useCallback(() => {}, [])\nreturn <button onClick={go} type="button" />\n}\n',
      filename: 'panel.tsx',
    },
  ],
  invalid: [
    // Only on one plain element.
    reported(`${GO}\nreturn <button onClick={go} type="button" />`),
    // On two attributes of one element, or on two elements: one finding.
    reported(
      `${GO}\nreturn <button onPointerUp={go} onPointerCancel={go} type="button" />`,
    ),
    reported(`${GO}\nreturn <div onScroll={go}><input onBlur={go} /></div>`),
    // An SVG element is a DOM element too.
    reported(`${GO}\nreturn <svg><path onClick={go} /></svg>`),
    // An async callback, and one with a type argument.
    reported(
      'const save = useCallback(async () => {}, [])\nreturn <button onClick={save} type="button" />',
    ),
    reported(
      'const pick = useCallback<(value: string) => void>(() => {}, [])\nreturn <select onChange={() => {}} onBlur={pick} />',
    ),
    // An imported alias of useCallback.
    {
      code: 'import { useCallback as stable } from \'react\'\nexport const Panel = () => {\nconst go = stable(() => {}, [])\nreturn <button onClick={go} type="button" />\n}\n',
      filename: 'panel.tsx',
      errors: [{ messageId: 'htmlOnly' }],
    },
    // React.useCallback through a default or a namespace import.
    {
      code: 'import React from \'react\'\nexport const Panel = () => {\nconst go = React.useCallback(() => {}, [])\nreturn <button onClick={go} type="button" />\n}\n',
      filename: 'panel.tsx',
      errors: [{ messageId: 'htmlOnly' }],
    },
    {
      code: 'import * as React from \'react\'\nexport const Panel = () => {\nconst go = React.useCallback(() => {}, [])\nreturn <button onClick={go} type="button" />\n}\n',
      filename: 'panel.tsx',
      errors: [{ messageId: 'htmlOnly' }],
    },
    // Two such callbacks: two findings.
    reported(
      'const open = useCallback(() => {}, [])\nconst close = useCallback(() => {}, [])\nreturn <div><button onClick={open} type="button" /><button onClick={close} type="button" /></div>',
      2,
    ),
  ],
})
