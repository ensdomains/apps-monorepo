import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { packageDir } from '../src/paths.ts'

const RULE = 'agent/no-callback-for-html'

const git = (root: string, args: ReadonlyArray<string>): string =>
  execFileSync(
    'git',
    [
      '-C',
      root,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { encoding: 'utf8' },
  ).trim()

const write = (root: string, files: Readonly<Record<string, string>>): void => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
}

type Finding = {
  readonly path: string
  readonly rule: string
  readonly line: number
  readonly severity: string
  readonly message: string
}

type Report = {
  readonly findings: ReadonlyArray<Finding>
  readonly errors: ReadonlyArray<string>
}

const roots: Array<string> = []

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    strict: true,
    target: 'ES2022',
    module: 'ESNext',
    moduleResolution: 'bundler',
    jsx: 'react-jsx',
  },
  include: ['src'],
})

/**
 * Commits `base` with a tsconfig, writes `change` over it, and runs the tool
 * on the working tree against that commit. Returns the rule's findings.
 */
const lintChange = (
  base: Readonly<Record<string, string>>,
  change: Readonly<Record<string, string>>,
): ReadonlyArray<Finding> => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-lint-callback-')))
  roots.push(root)
  git(root, ['init', '--quiet'])
  write(root, { 'tsconfig.json': TSCONFIG, ...base })
  git(root, ['add', '--all'])
  git(root, ['commit', '--quiet', '--message', 'base'])
  const commit = git(root, ['rev-parse', 'HEAD'])
  write(root, change)
  const run = spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--disable-warning=ExperimentalWarning',
      join(packageDir, 'src', 'cli.ts'),
      '--repo',
      root,
      '--base',
      commit,
      '--json',
    ],
    { encoding: 'utf8' },
  )
  const report: Report = JSON.parse(run.stdout)
  expect(report.errors).toEqual([])
  return report.findings.filter((finding) => finding.rule === RULE)
}

const EMPTY = { 'src/base.ts': 'export const BASE = 1\n' }

/** A component that declares `go` with `call` and renders `body`. */
const panel = (
  body: string,
  call = 'useCallback(() => {}, [])',
  imports = "import { useCallback, useEffect } from 'react'",
): string =>
  `${imports}\n\nexport const Panel = () => {\n  const go = ${call}\n${body}\n}\n`

const BUTTON = '  return <button onClick={go} type="button" />'

describe('agent/no-callback-for-html through the tool', () => {
  it('reports an added useCallback that only a plain button receives, once, at its name', () => {
    const findings = lintChange(EMPTY, { 'src/Panel.tsx': panel(BUTTON) })

    expect(findings).toEqual([
      expect.objectContaining({
        path: 'src/Panel.tsx',
        line: 4,
        severity: 'error',
        message: expect.stringContaining('DOM elements are neither'),
      }),
    ])
  })

  it('reports nothing for such a useCallback on a line the change leaves alone', () => {
    const findings = lintChange(
      { ...EMPTY, 'src/Panel.tsx': panel(BUTTON) },
      { 'src/Panel.tsx': `${panel(BUTTON)}\nexport const LABEL = 'panel'\n` },
    )

    expect(findings).toEqual([])
  })

  it("passes a callback also listed in an effect's dependencies", () => {
    const findings = lintChange(EMPTY, {
      'src/Panel.tsx': panel(`  useEffect(() => {}, [go])\n${BUTTON}`),
    })

    expect(findings).toEqual([])
  })

  it("passes a callback given to a component's prop", () => {
    const findings = lintChange(EMPTY, {
      'src/Panel.tsx': panel(
        '  return <Child onPick={go} />',
        undefined,
        "import { useCallback } from 'react'\nimport { Child } from './Child'",
      ),
    })

    expect(findings).toEqual([])
  })

  it('passes a ref callback on a plain element', () => {
    const findings = lintChange(EMPTY, {
      'src/Panel.tsx': panel('  return <div ref={go} />'),
    })

    expect(findings).toEqual([])
  })

  it('passes a callback called inside another function', () => {
    const findings = lintChange(EMPTY, {
      'src/Panel.tsx': panel(
        '  const run = () => go()\n  return <button onClick={run} type="button" />',
      ),
    })

    expect(findings).toEqual([])
  })

  it('reports React.useCallback like the named import', () => {
    const findings = lintChange(EMPTY, {
      'src/Panel.tsx': panel(
        BUTTON,
        'React.useCallback(() => {}, [])',
        "import React from 'react'",
      ),
    })

    expect(findings).toEqual([
      expect.objectContaining({ path: 'src/Panel.tsx', line: 4 }),
    ])
  })

  it('reports a callback on two plain elements once', () => {
    const findings = lintChange(EMPTY, {
      'src/Panel.tsx': panel(
        '  return (\n    <div onScroll={go}>\n      <button onClick={go} type="button" />\n    </div>\n  )',
      ),
    })

    expect(findings).toHaveLength(1)
  })

  it('reports nothing in a test file or a story, where the source rules are off', () => {
    const findings = lintChange(EMPTY, {
      'src/Panel.test.tsx': panel(BUTTON),
      'src/Panel.stories.tsx': panel(BUTTON),
    })

    expect(findings).toEqual([])
  })

  it('passes a generated component in components/ui, and reports the same file elsewhere', () => {
    const carousel = [
      "import * as React from 'react'",
      '',
      'export function Carousel({',
      '  children,',
      '  scrollPrev,',
      '  scrollNext,',
      '}: {',
      '  readonly children: React.ReactNode',
      '  readonly scrollPrev: () => void',
      '  readonly scrollNext: () => void',
      '}) {',
      '  const handleKeyDown = React.useCallback(',
      '    (event: React.KeyboardEvent<HTMLDivElement>) => {',
      "      if (event.key === 'ArrowLeft') scrollPrev()",
      "      if (event.key === 'ArrowRight') scrollNext()",
      '    },',
      '    [scrollPrev, scrollNext],',
      '  )',
      '  return (',
      '    <div aria-roledescription="carousel" onKeyDownCapture={handleKeyDown} role="region">',
      '      {children}',
      '    </div>',
      '  )',
      '}',
      '',
    ].join('\n')
    const findings = lintChange(EMPTY, {
      'src/components/ui/carousel.tsx': carousel,
      'src/components/carousel.tsx': carousel,
    })

    expect(findings).toEqual([
      expect.objectContaining({
        path: 'src/components/carousel.tsx',
        line: 12,
      }),
    ])
  })
})
