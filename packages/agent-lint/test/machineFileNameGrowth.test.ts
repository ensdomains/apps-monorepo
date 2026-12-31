import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterAll, describe, expect, it } from 'vitest'
import { runBiome } from '../src/biome.ts'
import { biomeBin, packageDir } from '../src/paths.ts'

// The machine-file-name plugin looks up each exported call in what the file imports from
// xstate. Done once per export, that lookup made the time grow with the file times its
// exports: over half a minute at 500 of them. These files export calls that make no machine
// and keep their one machine private, so the plugin reads the whole file and reports nothing,
// and only its time is measured.
const generated = (exports: number): string =>
  [
    "import { setup } from 'xstate'",
    'const shared = setup({})',
    'const machine = shared.createMachine({})',
    ...Array.from(
      { length: exports },
      (_, i) => `export const item${i} = buildItem({ position: ${i} })`,
    ),
    '',
  ].join('\n')

const root = mkdtempSync(join(tmpdir(), 'agent-lint-machine-growth-'))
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
    plugins: [join(packageDir, 'biome', 'plugins', 'machine-file-name.grit')],
  }),
)

/** The time of one run over a generated file, in milliseconds. */
const timeOf = (file: string): number => {
  const started = performance.now()
  const run = runBiome({ biome: biomeBin, config, cwd: root, files: [file] })
  const elapsed = performance.now() - started
  expect(run.errors).toEqual([])
  expect(run.diagnostics).toEqual([])
  return elapsed
}

describe('machine-file-name on a file with many exports', () => {
  it('takes less than three times as long on three times the exports', () => {
    writeFileSync(join(root, 'single.ts'), generated(100))
    writeFileSync(join(root, 'triple.ts'), generated(300))
    // Time that grows with the file at most triples here; time that grows with the file times
    // its exports grows ninefold. Each pair runs back to back and the smallest of five ratios
    // counts, so load that rises between the two sizes does not decide it.
    const ratios = [0, 1, 2, 3, 4].map(
      () => timeOf('triple.ts') / timeOf('single.ts'),
    )
    expect(Math.min(...ratios)).toBeLessThan(3)
  })
})
