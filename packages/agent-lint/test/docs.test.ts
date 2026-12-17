import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { holderOf, replaceBlock, ruleTable } from '../src/docs.ts'
import { packageDir } from '../src/paths.ts'
import { RULES } from '../src/registry.ts'

describe('replaceBlock', () => {
  const text = [
    'intro',
    '<!-- agent-lint:rules:start -->',
    'old',
    '<!-- agent-lint:rules:end -->',
    'outro',
  ].join('\n')

  it('replaces only the named block', () => {
    expect(replaceBlock(text, 'rules', 'new')).toBe(
      [
        'intro',
        '<!-- agent-lint:rules:start -->',
        'new',
        '<!-- agent-lint:rules:end -->',
        'outro',
      ].join('\n'),
    )
  })

  it('refuses a document without the block', () => {
    expect(() => replaceBlock('nothing here', 'rules', 'x')).toThrow()
  })
})

describe('ruleTable', () => {
  it('escapes pipes inside cells', () => {
    expect(
      ruleTable([{ id: 'r', wiki: ['a.md › a | b'], styleguide: [] }]),
    ).toContain('a.md › a \\| b')
  })

  it('gives each rule its name, what holds it and the wiki heading it follows, and nothing else', () => {
    const lines = ruleTable([
      {
        id: 'lint/style/useConst',
        wiki: ['typescript/README.md › Immutability constructs'],
        styleguide: [],
      },
    ]).split('\n')
    expect(lines).toEqual([
      '| Rule | Held by | Wiki page › heading (under standards/engineering) |',
      '| --- | --- | --- |',
      '| `lint/style/useConst` | Biome setting | typescript/README.md › Immutability constructs |',
    ])
  })

  it('names STYLEGUIDE.md only for a rule the wiki does not state, and says when neither does', () => {
    const table = ruleTable([
      { id: 'a', wiki: [], styleguide: ['Section › Heading'] },
      { id: 'b', wiki: [], styleguide: [] },
    ])
    expect(table).toContain('not in the wiki; STYLEGUIDE.md: Section › Heading')
    expect(table).toContain('not stated in the wiki or STYLEGUIDE.md')
  })
})

describe('holderOf', () => {
  it.each([
    ['lint/style/useConst', 'Biome setting'],
    ['plugin/no-emoji', 'Biome plugin `biome/plugins/no-emoji.grit`'],
    ['agent/no-throw', 'ESLint rule in `rules/`'],
    ['tsc/noUncheckedIndexedAccess', 'Compiler flag'],
    ['text/no-emoji-in-comments', 'Text check in `src/text.ts`'],
    [
      '@typescript-eslint/naming-convention',
      'ESLint rule of typescript-eslint',
    ],
    [
      '@eslint-react/no-leaked-conditional-rendering',
      'ESLint rule of @eslint-react/eslint-plugin',
    ],
    [
      '@tanstack/query/prefer-query-options',
      'ESLint rule of @tanstack/eslint-plugin-query',
    ],
    [
      'testing-library/prefer-find-by',
      'ESLint rule of eslint-plugin-testing-library',
    ],
  ])('%s is held by: %s', (id, holder) => {
    expect(holderOf(id)).toBe(holder)
  })
})

describe('the README', () => {
  it('carries the current rule table (run the docs script after changing the registry)', () => {
    const readme = readFileSync(join(packageDir, 'README.md'), 'utf8')
    expect(readme).toBe(replaceBlock(readme, 'rules', ruleTable(RULES)))
  })
})

describe('how the README says to run it', () => {
  it('names the root script with pnpm -w, which runs from any folder, and the root defines it', () => {
    const readme = readFileSync(join(packageDir, 'README.md'), 'utf8')
    const rootManifest: unknown = JSON.parse(
      readFileSync(join(packageDir, '..', '..', 'package.json'), 'utf8'),
    )
    expect(readme).toContain('pnpm -w lint:agent')
    expect(readme).not.toMatch(/^pnpm lint:agent/mu)
    expect(
      typeof rootManifest === 'object' &&
        rootManifest !== null &&
        'scripts' in rootManifest &&
        typeof rootManifest.scripts === 'object' &&
        rootManifest.scripts !== null &&
        'lint:agent' in rootManifest.scripts,
    ).toBe(true)
  })
})
