import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterAll, describe, expect, it } from 'vitest'
import { runBiome } from '../src/biome.ts'
import { biomeBin, packageDir } from '../src/paths.ts'

// The readonly-members plugin looks up each inline field in what the whole file writes. Done
// once per field, that lookup made the time grow with the file times its fields: minutes on a
// file of a few thousand lines. This file has two fields per line, each written or changed
// once at the end, so the plugin reports nothing and only its time is measured.
const generated = (blocks: number): string =>
  [
    ...Array.from(
      { length: blocks },
      (_, i) =>
        `export const step${i} = (state: { count: number; readonly items: string[] }) => state.count`,
    ),
    "export const bump = (state: { count: number; readonly items: string[] }) => { state.count += 1; state.items.push('x') }",
    '',
  ].join('\n')

const root = mkdtempSync(join(tmpdir(), 'agent-lint-growth-'))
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

/** The fastest of two runs over a generated file, in milliseconds. */
const fastestRun = (file: string): number =>
  Math.min(
    ...[0, 1].map(() => {
      const started = performance.now()
      const run = runBiome({
        biome: biomeBin,
        config,
        cwd: root,
        files: [file],
      })
      const elapsed = performance.now() - started
      expect(run.errors).toEqual([])
      expect(run.diagnostics).toEqual([])
      return elapsed
    }),
  )

describe('readonly-members on a long file', () => {
  it('takes less than three times as long on twice the fields', () => {
    writeFileSync(join(root, 'single.ts'), generated(500))
    writeFileSync(join(root, 'double.ts'), generated(1000))
    const single = fastestRun('single.ts')
    const double = fastestRun('double.ts')
    // Time that grows with the file doubles here; time that grows with the file times its
    // fields quadruples. The fastest of two runs keeps a busy machine from deciding it.
    expect(double / single).toBeLessThan(3)
  })
})
