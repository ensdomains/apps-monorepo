import { join } from 'node:path'
import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { createRule } from '../rules/create.ts'
import {
  BASE_EXPORTS_SETTING,
  exportedComponents,
} from '../rules/oneExportedComponent.ts'
import { asPlugin } from './eslintConfig.ts'

/** Reports each component the file exports, once, by its own name. */
const listExports = createRule({
  name: 'list-exports',
  meta: {
    type: 'suggestion',
    docs: { description: 'Lists the components a file exports' },
    messages: { exported: '{{name}}' },
    schema: [],
  },
  create(context) {
    return {
      Program(program) {
        for (const { component } of exportedComponents(
          program,
          context.sourceCode.visitorKeys,
        )) {
          context.report({
            node: component,
            messageId: 'exported',
            data: { name: component.name },
          })
        }
      },
    }
  },
})

const CONFIG: ReadonlyArray<Linter.Config> = [
  {
    files: ['**/*.tsx'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: {
      base: asPlugin('the export listing', {
        rules: { 'list-exports': listExports },
      }),
    },
    rules: { 'base/list-exports': 'error' },
    // No comment in the file may switch the listing off or add a message.
    linterOptions: {
      noInlineConfig: true,
      reportUnusedDisableDirectives: 'off',
    },
  },
]

/** The components a text exports, by name; undefined when it does not parse. */
const exportsOf = (
  path: string,
  text: string,
): ReadonlyArray<string> | undefined => {
  const messages = new Linter().verify(text, [...CONFIG], path)
  return messages.some((message) => message.fatal === true)
    ? undefined
    : messages
        .filter((message) => message.ruleId === 'base/list-exports')
        .map((message) => message.message)
}

/**
 * The ESLint settings that give agent/one-exported-component, by absolute
 * path, the components each changed component file's base version exported,
 * so that it reports only the exported components a change added.
 */
export const baseExportsSettings = (
  root: string,
  baseTexts: ReadonlyMap<string, string>,
): Readonly<Record<string, unknown>> => ({
  [BASE_EXPORTS_SETTING]: Object.fromEntries(
    [...baseTexts].flatMap(([path, text]) => {
      const names = path.endsWith('.tsx') ? exportsOf(path, text) : undefined
      return names === undefined ? [] : [[join(root, path), names] as const]
    }),
  ),
})
