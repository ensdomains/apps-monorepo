import { match, P } from 'ts-pattern'
import type { RuleEntry } from './registry.ts'

/** What the table shows of a registry entry. */
type TableEntry = Pick<RuleEntry, 'id' | 'wiki' | 'styleguide'>

const cell = (text: string): string => text.replaceAll('|', '\\|')

/** What holds a rule, read from its id. */
export const holderOf = (id: string): string =>
  match(id)
    .with(P.string.startsWith('lint/'), () => 'Biome setting')
    .with(
      P.string.startsWith('plugin/'),
      (plugin) =>
        `Biome plugin \`biome/plugins/${plugin.slice('plugin/'.length)}.grit\``,
    )
    .with(P.string.startsWith('agent/'), () => 'ESLint rule in `rules/`')
    .with(P.string.startsWith('tsc/'), () => 'Compiler flag')
    .with(P.string.startsWith('text/'), () => 'Text check in `src/text.ts`')
    .with(
      P.string.startsWith('@typescript-eslint/'),
      () => 'ESLint rule of typescript-eslint',
    )
    .with(
      P.string.startsWith('@eslint-react/'),
      () => 'ESLint rule of @eslint-react/eslint-plugin',
    )
    .with(
      P.string.startsWith('@tanstack/query/'),
      () => 'ESLint rule of @tanstack/eslint-plugin-query',
    )
    .with(
      P.string.startsWith('testing-library/'),
      () => 'ESLint rule of eslint-plugin-testing-library',
    )
    .otherwise(() => 'ESLint rule')

/** Where the rule is stated: its wiki headings, or STYLEGUIDE.md where the wiki has none. */
const statedIn = (rule: TableEntry): string => {
  if (rule.wiki.length > 0) return rule.wiki.join('<br>')
  if (rule.styleguide.length > 0) {
    return rule.styleguide
      .map((ref) => `not in the wiki; STYLEGUIDE.md: ${ref}`)
      .join('<br>')
  }
  return 'not stated in the wiki or STYLEGUIDE.md'
}

/** The markdown table of every agent-lint rule, what holds it and the wiki heading it follows. */
export const ruleTable = (rules: ReadonlyArray<TableEntry>): string =>
  [
    '| Rule | Held by | Wiki page › heading (under standards/engineering) |',
    '| --- | --- | --- |',
    ...rules.map(
      (rule) =>
        `| \`${rule.id}\` | ${cell(holderOf(rule.id))} | ${cell(statedIn(rule))} |`,
    ),
  ].join('\n')

const START = (name: string) => `<!-- agent-lint:${name}:start -->`
const END = (name: string) => `<!-- agent-lint:${name}:end -->`

/** Replaces the generated block named `name` in `text`, keeping everything else. */
export const replaceBlock = (
  text: string,
  name: string,
  content: string,
): string => {
  const start = text.indexOf(START(name))
  const end = text.indexOf(END(name))
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`no generated block named ${name}`)
  }
  return `${text.slice(0, start + START(name).length)}\n${content}\n${text.slice(end)}`
}
