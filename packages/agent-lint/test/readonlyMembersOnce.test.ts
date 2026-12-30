import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { runBiome } from '../src/biome.ts'
import { biomeBin, packageDir } from '../src/paths.ts'

// The readonly-members plugin gathers what a file writes from one statement and then judges
// the file's inline and private fields. That statement is found by its position, so a later
// statement that reads the same as the first one, at the top level or nested, starts no
// second round and no finding is reported twice.
const root = mkdtempSync(join(tmpdir(), 'agent-lint-once-'))
afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

const config = join(root, 'biome.json')
writeFileSync(
  config,
  JSON.stringify({
    root: true,
    vcs: { enabled: false },
    formatter: { enabled: false },
    assist: { enabled: false },
    linter: { enabled: true, rules: { preset: 'none' } },
    plugins: [join(packageDir, 'biome', 'plugins', 'readonly-members.grit')],
  }),
)

const FIELD =
  'Mark this field readonly: write `readonly name: T` and copy the object to change it.'
const PRIVATE_FIELD =
  'Mark this private field readonly: nothing in this file writes it after the constructor.'

/** The plugin's findings in a file, as `line:column message`, sorted. */
const findings = (name: string, text: string): ReadonlyArray<string> => {
  writeFileSync(join(root, name), text)
  const run = runBiome({ biome: biomeBin, config, cwd: root, files: [name] })
  return run.diagnostics
    .filter((d) => d.rule === 'plugin/readonly-members')
    .map((d) => `${d.line}:${d.column ?? 0} ${d.message}`)
    .sort()
}

const expected = [
  `3:11 ${FIELD}`,
  `4:12 ${FIELD}`,
  `11:3 ${PRIVATE_FIELD}`,
].sort()

describe('readonly-members reports each field once', () => {
  it('when the first statement occurs again, at the top level and nested', () => {
    const text = [
      'prepare()',
      'export const describeItem = (',
      '  item: { label: string },',
      '  extra: { size: number },',
      ') => {',
      '  prepare()',
      '  if (item.label) { prepare() }',
      '  return () => { prepare() }',
      '}',
      'export class Holder {',
      '  private total = 0',
      '  show() { prepare(); return this.total }',
      '}',
      'prepare()',
      'prepare()',
      '',
    ].join('\n')
    expect(findings('repeated.ts', text)).toEqual(expected)
  })

  it('when code that does not parse comes before statements in several places', () => {
    const text = [
      '}',
      'export const describeItem = (',
      '  item: { label: string },',
      '  extra: { size: number },',
      ') => item.label + extra.size',
      '}',
      'export const limit = 1',
      ')',
      'export class Holder {',
      '  private total = 0',
      '  show() { return this.total }',
      '}',
      ']',
      'export const other = 2',
      '',
    ].join('\n')
    expect(findings('unparsed.ts', text)).toEqual(
      [`3:11 ${FIELD}`, `4:12 ${FIELD}`, `10:3 ${PRIVATE_FIELD}`].sort(),
    )
  })
})
